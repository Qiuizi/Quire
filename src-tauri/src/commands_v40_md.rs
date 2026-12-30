//! V040-B13：正文导出 Markdown（document_export_markdown / cancel）。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use quire_core::{AppError, DocumentKind};
use quire_office_meta::limits::OfficeLimits;
use quire_office_meta::markdown_export::{
    base64_encode, convert_csv, convert_docx, convert_epub, convert_html, convert_pptx, convert_xlsx,
    MarkdownConversion,
};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands_v40_create::register_written_path;
use crate::m2_state::M2State;
use crate::state::{AppCtx, AppState};

const MAX_SOURCE_BYTES: u64 = 200 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 500 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownExportResult {
    pub target_path: String,
    pub assets_dir: Option<String>,
    pub image_count: u32,
    pub annotation_count: u32,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownExportCancelResult {
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImageMode {
    Assets,
    Embedded,
    None,
}

impl ImageMode {
    fn parse(raw: Option<&str>) -> Result<Self, AppError> {
        match raw.map(|s| s.trim()) {
            None | Some("") | Some("assets") => Ok(ImageMode::Assets),
            Some("embedded") => Ok(ImageMode::Embedded),
            Some("none") => Ok(ImageMode::None),
            Some(other) => Err(AppError::invalid_argument(format!(
                "不支持的图片处理方式：{other}"
            ))),
        }
    }
}

fn check_cancel(flag: Option<&Arc<AtomicBool>>) -> Result<(), AppError> {
    if flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
        return Err(AppError::render_cancelled());
    }
    Ok(())
}

fn lang_from_ext(path: &Path) -> String {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "rs" => "rust".to_string(),
        "ts" => "typescript".to_string(),
        "tsx" => "tsx".to_string(),
        "js" | "mjs" | "cjs" => "javascript".to_string(),
        "jsx" => "jsx".to_string(),
        "py" => "python".to_string(),
        "md" => "markdown".to_string(),
        other => other.to_string(),
    }
}

fn convert_pdf(bytes: &[u8], warnings: &mut Vec<String>, cancel: Option<&Arc<AtomicBool>>) -> Result<String, AppError> {
    warnings.push("pdfBestEffort".to_string());
    let doc = quire_pdf::PdfDoc::open(Arc::new(bytes.to_vec())).map_err(|e| {
        let s = e.to_string();
        if s.contains("加密") || s.contains("密码") {
            AppError::unsupported_format_reason("PDF 已加密，无法导出文字", "encrypted")
        } else {
            AppError::parse_failed(format!("PDF 解析失败：{s}"))
        }
    })?;
    let count = doc.page_count();
    let mut sections = Vec::new();
    let mut any_text = false;
    for i in 0..count {
        check_cancel(cancel)?;
        let page = doc
            .page_text(i)
            .map_err(|e| AppError::parse_failed(format!("PDF 文本层提取失败：{e}")))?;
        let mut text = String::new();
        let mut last_y: Option<f32> = None;
        let mut last_x_end: Option<f32> = None;
        for item in &page.items {
            let t = item.text.trim();
            if t.is_empty() {
                if !text.is_empty() && !text.ends_with(' ') && !text.ends_with('\n') {
                    text.push(' ');
                }
                continue;
            }
            if let Some(ly) = last_y {
                let dy = (item.rect.y - ly).abs();
                if dy > item.rect.h.max(4.0) * 0.6 {
                    text.push('\n');
                }
            }
            text.push_str(t);
            last_y = Some(item.rect.y);
            last_x_end = Some(item.rect.x + item.rect.w);
        }
        let _ = last_x_end;
        let text = text.trim();
        if !text.is_empty() {
            any_text = true;
            sections.push(format!("## 第 {} 页\n\n{}", i + 1, text));
        } else {
            sections.push(format!("## 第 {} 页", i + 1));
        }
    }
    if !any_text {
        warnings.push("noTextLayer".to_string());
    }
    Ok(sections.join("\n\n"))
}

fn convert_markdown_local_images(
    text: &str,
    source_dir: &Path,
    conv: &mut MarkdownConversion,
) -> String {
    let b = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == b'!' && i + 1 < b.len() && b[i + 1] == b'[' {
            if let Some(close_alt) = find_bytes(b, i + 2, b"](") {
                if let Some(close_url) = find_bytes(b, close_alt + 2, b")") {
                    let alt = &text[i + 2..close_alt];
                    let raw_url = &text[close_alt + 2..close_url];
                    let url_trim = raw_url.trim();
                    let lower = url_trim.to_ascii_lowercase();
                    if !lower.starts_with("http://")
                        && !lower.starts_with("https://")
                        && !lower.starts_with("data:")
                        && !lower.starts_with('#')
                    {
                        let clean = url_trim.split([' ', '#', '?']).next().unwrap_or(url_trim);
                        let candidate = source_dir.join(clean);
                        let ext = candidate
                            .extension()
                            .map(|e| e.to_string_lossy().to_ascii_lowercase())
                            .unwrap_or_default();
                        if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg") {
                            if let Ok(bytes) = std::fs::read(&candidate) {
                                if let Some(tok) = conv.add_image(alt, bytes, &ext) {
                                    out.push_str(&tok);
                                    i = close_url + 1;
                                    continue;
                                }
                            }
                        } else if matches!(ext.as_str(), "emf" | "wmf") {
                            if !conv.warnings.iter().any(|w| w == "unsupportedImageFormat") {
                                conv.warnings.push("unsupportedImageFormat".to_string());
                            }
                        }
                    }
                    out.push_str(&text[i..close_url + 1]);
                    i = close_url + 1;
                    continue;
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn find_bytes(h: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if from >= h.len() || needle.is_empty() || h.len() - from < needle.len() {
        return None;
    }
    h[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

fn apply_image_mode(mut markdown: String, conv: &MarkdownConversion, mode: ImageMode, assets_name: Option<&str>) -> (String, u32) {
    let mut count = 0u32;
    if mode == ImageMode::None {
        // 去掉图片语法，只保留 alt 文本
        let mut out = String::new();
        let b = markdown.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'!' && i + 1 < b.len() && b[i + 1] == b'[' {
                if let Some(ca) = find_bytes(b, i + 2, b"](") {
                    if let Some(cu) = find_bytes(b, ca + 2, b")") {
                        let alt = &markdown[i + 2..ca];
                        out.push_str(alt.trim());
                        i = cu + 1;
                        continue;
                    }
                }
            }
            let ch = markdown[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        markdown = out;
        return (markdown, 0);
    }
    for (idx, img) in conv.images.iter().enumerate() {
        let token = format!("quire-image-export:{idx}");
        if !markdown.contains(&token) {
            continue;
        }
        let url = match mode {
            ImageMode::Assets => format!(
                "{}/{}",
                assets_name.unwrap_or("assets"),
                img.name
            ),
            ImageMode::Embedded => format!("data:{};base64,{}", img.mime, base64_encode(&img.bytes)),
            ImageMode::None => unreachable!(),
        };
        let occurrences = markdown.matches(&token).count() as u32;
        count += occurrences;
        markdown = markdown.replace(&token, &url);
    }
    (markdown, count)
}

fn apply_annotations(
    markdown: &str,
    annotations: &[quire_store::annotations::Annotation],
    warnings: &mut Vec<String>,
) -> (String, u32) {
    if annotations.is_empty() {
        return (markdown.to_string(), 0);
    }
    let mut blocks: Vec<String> = markdown
        .split("\n\n")
        .map(|s| s.to_string())
        .collect();
    let mut appended: Vec<String> = Vec::new();
    let mut count = 0u32;
    for a in annotations {
        let quote = a.quote.trim();
        let note = a.note.as_deref().unwrap_or("").trim();
        if quote.is_empty() && note.is_empty() {
            continue;
        }
        let mut comment = String::from("> **批注**");
        if !note.is_empty() {
            comment.push_str(&format!("：{}", note.replace('\n', "\n> ")));
        }
        if !quote.is_empty() {
            comment.push_str(&format!("\n> 摘录：{}", quote.replace('\n', "\n> ")));
        }
        count += 1;
        let target = if quote.is_empty() {
            None
        } else {
            blocks.iter().rposition(|b| b.contains(quote))
        };
        if let Some(pos) = target {
            blocks.insert(pos + 1, comment);
        } else {
            inserted_marker_annotation(&mut appended, &mut blocks, comment);
            if !warnings.iter().any(|w| w == "annotationUnanchored") {
                warnings.push("annotationUnanchored".to_string());
            }
        }
    }
    blocks.extend(appended);
    (blocks.join("\n\n"), count)
}

fn inserted_marker_annotation(appended: &mut Vec<String>, _blocks: &mut [String], comment: String) {
    appended.push(comment);
}

async fn run_export(
    ctx: AppCtx,
    m2: Arc<crate::m2_state::M2Backend>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    overwrite_existing: Option<bool>,
    image_mode: Option<String>,
    include_annotations: Option<bool>,
    request_id: Option<String>,
    progress: Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<MarkdownExportResult, AppError> {
    let mode = ImageMode::parse(image_mode.as_deref())?;
    let overwrite = overwrite_existing.unwrap_or(false);
    let include_ann = include_annotations.unwrap_or(false);
    let target = PathBuf::from(&target_path);
    if target_path.trim().is_empty() {
        return Err(AppError::invalid_argument("目标路径为空"));
    }
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    if !parent.is_dir() {
        return Err(AppError::not_found(format!(
            "目标目录不存在：{}",
            parent.display()
        )));
    }
    if target.exists() && !overwrite {
        return Err(AppError::target_exists(target_path.clone()));
    }
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export".to_string());
    let assets_dir = parent.join(format!("{stem}_assets"));
    if mode == ImageMode::Assets && assets_dir.exists() && !overwrite {
        let non_empty = std::fs::read_dir(&assets_dir)
            .map(|mut it| it.next().is_some())
            .unwrap_or(false);
        if non_empty {
            return Err(AppError::target_exists(assets_dir.display().to_string()));
        }
    }

    let cancel_for_block = cancel.clone();
    let progress_for_block = progress.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<MarkdownExportResult, AppError> {
        let emit = |phase: &str, done: u32, total: u32| {
            if let Some(cb) = progress_for_block.as_ref() {
                cb(phase, done, total);
            }
        };
        emit("parse", 0, 3);
        check_cancel(cancel_for_block.as_ref())?;
        let snap = ctx.snapshot(doc_id, rev)?;
        if snap.bytes.len() as u64 > MAX_SOURCE_BYTES {
            return Err(AppError::budget_exceeded(
                snap.bytes.len() as u64,
                MAX_SOURCE_BYTES,
            ));
        }
        let source_path = PathBuf::from(&snap.key.canonical_path);
        let source_dir = source_path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
        let limits = OfficeLimits::default();
        emit("parse", 1, 3);
        emit("convert", 0, 3);
        check_cancel(cancel_for_block.as_ref())?;
        let conv = match snap.kind {
            DocumentKind::Docx => convert_docx(&snap.bytes, &limits)?,
            DocumentKind::Html => {
                convert_html(&snap.bytes, &limits, &source_path, doc_id, rev)?
            }
            DocumentKind::Epub => convert_epub(&snap.bytes, &limits)?,
            DocumentKind::Xlsx => convert_xlsx(&snap.bytes)?,
            DocumentKind::Csv => {
                let delim = if source_path
                    .extension()
                    .map(|e| e.to_string_lossy().eq_ignore_ascii_case("tsv"))
                    .unwrap_or(false)
                {
                    b'\t'
                } else {
                    b','
                };
                convert_csv(&snap.bytes, delim)?
            }
            DocumentKind::Pptx => convert_pptx(&snap.bytes, &limits)?,
            DocumentKind::Markdown => {
                let text = quire_core::decode_text(&snap.bytes).text;
                let mut c = MarkdownConversion::default();
                c.markdown = convert_markdown_local_images(&text, &source_dir, &mut c);
                c
            }
            DocumentKind::Text => {
                let mut c = MarkdownConversion::default();
                c.markdown = quire_core::decode_text(&snap.bytes).text;
                c
            }
            DocumentKind::Code => {
                let mut c = MarkdownConversion::default();
                let text = quire_core::decode_text(&snap.bytes).text;
                let lang = lang_from_ext(&source_path);
                let fence = if text.contains("```") { "````" } else { "```" };
                c.markdown = format!("{fence}{lang}\n{}\n{fence}", text.trim_end_matches('\n'));
                c
            }
            DocumentKind::Pdf => {
                let mut c = MarkdownConversion::default();
                let mut warnings = Vec::new();
                let body = convert_pdf(&snap.bytes, &mut warnings, cancel_for_block.as_ref())?;
                c.markdown = body;
                c.warnings = warnings;
                c
            }
            DocumentKind::Image | DocumentKind::Unknown => {
                return Err(AppError::unsupported_format(format!(
                    "document_export_markdown 不支持文档类型：{}",
                    snap.kind.display_name()
                )));
            }
        };
        emit("convert", 3, 3);
        check_cancel(cancel_for_block.as_ref())?;

        // 图片预算与输出
        let total_img: u64 = conv.images.iter().map(|i| i.bytes.len() as u64).sum();
        if mode != ImageMode::None && total_img > MAX_IMAGE_BYTES {
            return Err(AppError::budget_exceeded(total_img, MAX_IMAGE_BYTES));
        }
        emit("images", 0, conv.images.len().max(1) as u32);
        let assets_name = assets_dir.file_name().map(|s| s.to_string_lossy().into_owned());
        let mut created_assets_dir = false;
        let mut written_images: Vec<PathBuf> = Vec::new();
        let cleanup = |created_dir: bool, files: &[PathBuf]| {
            if created_dir {
                let _ = std::fs::remove_dir_all(&assets_dir);
            } else {
                for f in files {
                    let _ = std::fs::remove_file(f);
                }
            }
        };
        if mode == ImageMode::Assets && !conv.images.is_empty() {
            if !assets_dir.exists() {
                if let Err(e) = std::fs::create_dir_all(&assets_dir) {
                    return Err(AppError::save_failed(format!("无法创建资源目录：{e}")));
                }
                created_assets_dir = true;
            }
            for (i, img) in conv.images.iter().enumerate() {
                if let Some(flag) = cancel_for_block.as_ref() {
                    if flag.load(Ordering::SeqCst) {
                        cleanup(created_assets_dir, &written_images);
                        return Err(AppError::render_cancelled());
                    }
                }
                let dest = assets_dir.join(&img.name);
                if let Err(e) = std::fs::write(&dest, &img.bytes) {
                    cleanup(created_assets_dir, &written_images);
                    return Err(AppError::save_failed(format!("图片写入失败：{e}")));
                }
                written_images.push(dest);
                emit("images", (i + 1) as u32, conv.images.len() as u32);
            }
        } else {
            emit("images", conv.images.len().max(1) as u32, conv.images.len().max(1) as u32);
        }

        let (mut markdown, image_count) =
            apply_image_mode(conv.markdown.clone(), &conv, mode, assets_name.as_deref());
        let mut warnings = conv.warnings.clone();
        let mut annotation_count = 0u32;
        if include_ann {
            let anns = m2
                .library
                .with_conn(|conn| {
                    let norm = quire_store::identity::normalize_path(&snap.key.canonical_path.to_string_lossy());
                    let Some(doc) = quire_store::identity::find_by_path(conn, &norm)? else {
                        return Ok(Vec::new());
                    };
                    quire_store::annotations::list_annotations(conn, &doc.doc_key)
                })
                .unwrap_or_default();
            let (md, cnt) = apply_annotations(&markdown, &anns, &mut warnings);
            markdown = md;
            annotation_count = cnt;
        }

        emit("write", 0, 1);
        check_cancel(cancel_for_block.as_ref())?;
        let bytes = markdown.as_bytes();
        if let Err(e) = quire_store::atomic_file::atomic_write_checked(&target, bytes, overwrite) {
            cleanup(created_assets_dir, &written_images);
            return Err(e);
        }
        emit("write", 1, 1);
        register_written_path(&target);
        for p in &written_images {
            register_written_path(p);
        }
        if created_assets_dir {
            register_written_path(&assets_dir);
        }
        let assets_out = if mode == ImageMode::Assets && image_count > 0 {
            Some(assets_dir.display().to_string())
        } else {
            None
        };
        Ok(MarkdownExportResult {
            target_path: target_path.clone(),
            assets_dir: assets_out,
            image_count,
            annotation_count,
            warnings,
        })
    })
    .await
    .map_err(|e| AppError::io(format!("Markdown 导出任务异常：{e}")))?;
    let _ = request_id;
    result
}

#[derive(Debug, Clone)]
pub struct ExportOptions {
    pub overwrite_existing: Option<bool>,
    pub image_mode: Option<String>,
    pub include_annotations: Option<bool>,
    pub request_id: Option<String>,
}

pub async fn document_export_markdown_impl(
    ctx: AppCtx,
    m2: Arc<crate::m2_state::M2Backend>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    opts: ExportOptions,
    progress: Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<MarkdownExportResult, AppError> {
    run_export(
        ctx,
        m2,
        doc_id,
        rev,
        target_path,
        opts.overwrite_existing,
        opts.image_mode,
        opts.include_annotations,
        opts.request_id,
        progress,
        cancel,
    )
    .await
}

#[tauri::command]
pub async fn document_export_markdown(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    overwrite_existing: Option<bool>,
    image_mode: Option<String>,
    include_annotations: Option<bool>,
    request_id: Option<String>,
) -> Result<MarkdownExportResult, AppError> {
    use tauri::Emitter;
    let backend = m2.backend()?;
    let cancel = request_id.as_ref().map(|rid| backend.cancels.register(rid));
    let rid2 = request_id.clone();
    let app2 = app.clone();
    let progress = if let Some(rid) = request_id.clone() {
        Some(Arc::new(move |phase: &str, done: u32, total: u32| {
            let _ = app2.emit(
                "quire://task-progress",
                serde_json::json!({ "requestId": rid, "phase": phase, "done": done, "total": total }),
            );
        }) as Arc<dyn Fn(&str, u32, u32) + Send + Sync>)
    } else {
        None
    };
    let opts = ExportOptions {
        overwrite_existing,
        image_mode,
        include_annotations,
        request_id: request_id.clone(),
    };
    let res = document_export_markdown_impl(
        state.ctx(),
        backend.clone(),
        doc_id,
        rev,
        target_path,
        opts,
        progress,
        cancel,
    )
    .await;
    if let Some(rid) = rid2.as_ref() {
        backend.cancels.remove(rid);
    }
    res
}

#[tauri::command]
pub async fn document_export_markdown_cancel(
    m2: State<'_, M2State>,
    request_id: String,
) -> Result<MarkdownExportCancelResult, AppError> {
    let cancelled = m2.backend()?.cancels.cancel(&request_id);
    Ok(MarkdownExportCancelResult { cancelled })
}