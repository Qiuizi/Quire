//! v0.4.0 B14：内置导出 PDF（print_export_prepare / print_export_pdf / print_export_preview /
//! print_export_cancel）与在文件夹中显示（reveal_in_folder）。

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use lopdf::{Document, Object, Stream};
use quire_core::{AppError, DocumentKind};
use quire_office_meta::html_preview::{sanitize_html_document, sanitize_html_for_print};
use quire_office_meta::markdown_export::base64_encode;
use quire_office_meta::OfficeLimits;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::commands_v40_create::register_written_path;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

pub const MAX_EXPORT_HTML_BYTES: u64 = 200 * 1024 * 1024;
pub const EXPORT_TIMEOUT_MS: u64 = 120_000;

static UNIQUE_COUNTER: AtomicU64 = AtomicU64::new(1);

/* -------------------------------------------------------------------------- */
/* DTO                                                                        */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PdfExportRange {
    All,
    Current { current_page: u32 },
    Pages { pages: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfMargins {
    pub top_mm: f64,
    pub bottom_mm: f64,
    pub left_mm: f64,
    pub right_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MarginsSetting {
    Named(String),
    Mm(PdfMargins),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPaper {
    pub width_mm: f64,
    pub height_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HeaderFooterOptions {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub show_page_numbers: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportOptions {
    #[serde(default)]
    pub range: Option<PdfExportRange>,
    #[serde(default)]
    pub paper_size: Option<String>,
    #[serde(default)]
    pub custom_paper: Option<CustomPaper>,
    #[serde(default)]
    pub orientation: Option<String>,
    #[serde(default)]
    pub margins: Option<MarginsSetting>,
    #[serde(default)]
    pub include_annotations: Option<bool>,
    #[serde(default)]
    pub fit_pdf_to_paper: Option<bool>,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub print_background: Option<bool>,
    #[serde(default)]
    pub header_footer: Option<HeaderFooterOptions>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourcePageSize {
    pub width_mm: f64,
    pub height_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintExportPrepareResult {
    pub export_id: String,
    pub page_count: Option<u32>,
    pub source_page_size: Option<SourcePageSize>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintExportPdfResult {
    pub target_path: String,
    pub bytes: u64,
    pub page_count: u32,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintExportPreviewResult {
    pub preview_path: String,
    pub page_count: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintExportCancelResult {
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RevealInFolderResult {
    pub revealed: bool,
}

/* -------------------------------------------------------------------------- */
/* 选项解析                                                                   */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq)]
struct MarginsPt {
    top: f64,
    bottom: f64,
    left: f64,
    right: f64,
}

#[derive(Debug, Clone, PartialEq)]
struct ResolvedOptions {
    range: PdfExportRange,
    /// 纵向纸张尺寸（pt）。
    paper_width_pt: f64,
    paper_height_pt: f64,
    landscape: bool,
    margins_pt: MarginsPt,
    include_annotations: bool,
    fit_pdf_to_paper: bool,
    scale: f64,
    print_background: bool,
    header_footer: HeaderFooterOptions,
}

fn invalid_arg(message: impl Into<String>) -> AppError {
    AppError::invalid_argument(message)
}

fn invalid_range(message: impl Into<String>) -> AppError {
    AppError::invalid_argument_reason(message, "invalidPageRange")
}

fn mm_to_pt(mm: f64) -> f64 {
    mm * 72.0 / 25.4
}

fn mm_to_in(mm: f64) -> f64 {
    mm / 25.4
}

fn paper_mm(name: &str) -> Option<(f64, f64)> {
    match name.trim().to_ascii_lowercase().as_str() {
        "a3" => Some((297.0, 420.0)),
        "a4" => Some((210.0, 297.0)),
        "a5" => Some((148.0, 210.0)),
        "b5" => Some((176.0, 250.0)),
        "letter" => Some((215.9, 279.4)),
        "legal" => Some((215.9, 355.6)),
        _ => None,
    }
}

/// 解析页码范围表达式。`total = None` 时只检查语法，不检查越界。
fn parse_pages_spec(spec: &str, total: Option<u32>) -> Result<Vec<u32>, AppError> {
    let text = spec.trim();
    if text.is_empty() {
        return Err(invalid_range("页码范围为空"));
    }
    let mut set: BTreeSet<u32> = BTreeSet::new();
    for raw_part in text.split(',') {
        let part = raw_part.trim();
        if part.is_empty() {
            return Err(invalid_range(format!("页码范围格式非法：{spec}")));
        }
        let parse_num = |s: &str| -> Result<u32, AppError> {
            if s.is_empty() || !s.chars().all(|c| c.is_ascii_digit()) {
                return Err(invalid_range(format!("页码范围格式非法：{spec}")));
            }
            s.parse::<u32>()
                .map_err(|_| invalid_range(format!("页码范围格式非法：{spec}")))
        };
        if let Some(idx) = part.find('-') {
            let (a, b) = part.split_at(idx);
            let b = &b[1..];
            if a.contains('-') || b.contains('-') {
                return Err(invalid_range(format!("页码范围格式非法：{spec}")));
            }
            let start = parse_num(a.trim())?;
            let end = parse_num(b.trim())?;
            if start == 0 || end == 0 || start > end {
                return Err(invalid_range(format!("页码范围非法：{spec}")));
            }
            if let Some(t) = total {
                if end > t {
                    return Err(invalid_range(format!("页码范围超出总页数 {t}：{spec}")));
                }
            }
            if let Some(t) = total {
                if start > t {
                    return Err(invalid_range(format!("页码范围超出总页数 {t}：{spec}")));
                }
            }
            let iter_end = match total {
                Some(t) => end.min(t),
                None => end.min(end.saturating_add(0)),
            };
            if total.is_none() && end.saturating_sub(start) > 100_000 {
                return Err(invalid_range("页码范围过大"));
            }
            for p in start..=iter_end {
                set.insert(p);
            }
        } else {
            let p = parse_num(part)?;
            if p == 0 {
                return Err(invalid_range(format!("页码范围非法：{spec}")));
            }
            if let Some(t) = total {
                if p > t {
                    return Err(invalid_range(format!("页码范围超出总页数 {t}：{spec}")));
                }
            }
            set.insert(p);
        }
    }
    if set.is_empty() {
        return Err(invalid_range("页码范围为空"));
    }
    Ok(set.into_iter().collect())
}

#[derive(Debug, Clone, PartialEq)]
struct RangePlan {
    /// 1 基原始页号，升序去重。
    pages: Vec<u32>,
    all: bool,
}

fn parse_range_plan(range: &PdfExportRange, total: u32) -> Result<RangePlan, AppError> {
    if total == 0 {
        return Err(invalid_range("文档没有可导出的页面"));
    }
    let pages = match range {
        PdfExportRange::All => (1..=total).collect(),
        PdfExportRange::Current { current_page } => {
            if *current_page == 0 || *current_page > total {
                return Err(invalid_range(format!(
                    "当前页超出总页数 {total}：{current_page}"
                )));
            }
            vec![*current_page]
        }
        PdfExportRange::Pages { pages } => parse_pages_spec(pages, Some(total))?,
    };
    let all = pages.len() == total as usize
        && pages
            .iter()
            .enumerate()
            .all(|(idx, p)| *p == idx as u32 + 1);
    Ok(RangePlan { pages, all })
}

fn validate_range_syntax(range: &PdfExportRange) -> Result<(), AppError> {
    match range {
        PdfExportRange::All => Ok(()),
        PdfExportRange::Current { current_page } => {
            if *current_page == 0 {
                Err(invalid_range("当前页必须从 1 开始"))
            } else {
                Ok(())
            }
        }
        PdfExportRange::Pages { pages } => parse_pages_spec(pages, None).map(|_| ()),
    }
}

fn resolve_options(raw: Option<PdfExportOptions>, is_pdf: bool) -> Result<ResolvedOptions, AppError> {
    let raw = raw.unwrap_or_default();
    let (paper_w_mm, paper_h_mm) = if let Some(custom) = raw.custom_paper {
        if !custom.width_mm.is_finite()
            || !custom.height_mm.is_finite()
            || custom.width_mm <= 0.0
            || custom.height_mm <= 0.0
            || custom.width_mm > 5000.0
            || custom.height_mm > 5000.0
        {
            return Err(invalid_arg("自定义纸张尺寸非法"));
        }
        (custom.width_mm, custom.height_mm)
    } else if let Some(name) = raw.paper_size.as_deref() {
        paper_mm(name).ok_or_else(|| invalid_arg(format!("不支持的纸张尺寸：{name}")))?
    } else {
        paper_mm("a4").unwrap()
    };
    let landscape = match raw.orientation.as_deref().unwrap_or("portrait") {
        "portrait" => false,
        "landscape" => true,
        other => return Err(invalid_arg(format!("不支持的页面方向：{other}"))),
    };
    let (actual_w_mm, actual_h_mm) = if landscape {
        (paper_h_mm, paper_w_mm)
    } else {
        (paper_w_mm, paper_h_mm)
    };
    let margins_mm = match &raw.margins {
        None => PdfMargins {
            top_mm: 20.0,
            bottom_mm: 20.0,
            left_mm: 20.0,
            right_mm: 20.0,
        },
        Some(MarginsSetting::Named(s)) => {
            if s.eq_ignore_ascii_case("source") {
                // HTML 类文档不传 DOCX 页边距时，沿用默认 20mm；PDF 源 fit 时 source 表示 0 边距。
                if is_pdf {
                    PdfMargins {
                        top_mm: 0.0,
                        bottom_mm: 0.0,
                        left_mm: 0.0,
                        right_mm: 0.0,
                    }
                } else {
                    PdfMargins {
                        top_mm: 20.0,
                        bottom_mm: 20.0,
                        left_mm: 20.0,
                        right_mm: 20.0,
                    }
                }
            } else {
                return Err(invalid_arg(format!("不支持的页边距设置：{s}")));
            }
        }
        Some(MarginsSetting::Mm(m)) => *m,
    };
    for (name, v) in [
        ("topMm", margins_mm.top_mm),
        ("bottomMm", margins_mm.bottom_mm),
        ("leftMm", margins_mm.left_mm),
        ("rightMm", margins_mm.right_mm),
    ] {
        if !v.is_finite() || v < 0.0 || v > 2000.0 {
            return Err(invalid_arg(format!("页边距 {name} 非法")));
        }
    }
    if margins_mm.left_mm + margins_mm.right_mm >= actual_w_mm
        || margins_mm.top_mm + margins_mm.bottom_mm >= actual_h_mm
    {
        return Err(invalid_arg("页边距过大，页面内容区为空"));
    }
    let scale = raw.scale.unwrap_or(1.0);
    if !scale.is_finite() || !(0.1..=2.0).contains(&scale) {
        return Err(invalid_arg("缩放比例必须在 0.1 到 2.0 之间"));
    }
    let header_footer = raw.header_footer.unwrap_or_default();
    let range = raw.range.unwrap_or(PdfExportRange::All);
    validate_range_syntax(&range)?;
    Ok(ResolvedOptions {
        range,
        paper_width_pt: mm_to_pt(paper_w_mm),
        paper_height_pt: mm_to_pt(paper_h_mm),
        landscape,
        margins_pt: MarginsPt {
            top: mm_to_pt(margins_mm.top_mm),
            bottom: mm_to_pt(margins_mm.bottom_mm),
            left: mm_to_pt(margins_mm.left_mm),
            right: mm_to_pt(margins_mm.right_mm),
        },
        include_annotations: raw.include_annotations.unwrap_or(is_pdf),
        fit_pdf_to_paper: raw.fit_pdf_to_paper.unwrap_or(false),
        scale,
        print_background: raw.print_background.unwrap_or(true),
        header_footer,
    })
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                       */
/* -------------------------------------------------------------------------- */

fn unique_suffix() -> String {
    let n = UNIQUE_COUNTER.fetch_add(1, Ordering::SeqCst);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}-{:x}-{n}", std::process::id(), now)
}

fn cache_dir(m2: &M2Backend) -> PathBuf {
    m2.app_data_dir.join("cache").join("pdf-export")
}

fn ensure_cache_dir(m2: &M2Backend) -> Result<PathBuf, AppError> {
    let dir = cache_dir(m2);
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::io(format!("无法创建 PDF 导出缓存目录：{e}")))?;
    Ok(dir)
}

fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err(AppError::save_failed(format!(
                "目标目录不存在：{}",
                parent.display()
            )));
        }
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let tmp = parent.join(format!(".quire-pdf-tmp-{}.part", unique_suffix()));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(map_write_err(e));
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(map_write_err(e));
    }
    Ok(())
}

fn map_write_err(e: std::io::Error) -> AppError {
    // Windows ERROR_DISK_FULL = 112, ERROR_HANDLE_DISK_FULL = 39; Unix ENOSPC = 28.
    let disk_full = e.raw_os_error() == Some(112)
        || e.raw_os_error() == Some(39)
        || e.raw_os_error() == Some(28);
    if disk_full {
        AppError::disk_full(format!("磁盘空间不足：{e}"))
    } else {
        AppError::save_failed(format!("写入文件失败：{e}"))
    }
}

fn check_cancel(cancel: Option<&Arc<std::sync::atomic::AtomicBool>>) -> Result<(), AppError> {
    if cancel
        .map(|c| c.load(Ordering::SeqCst))
        .unwrap_or(false)
    {
        Err(AppError::render_cancelled())
    } else {
        Ok(())
    }
}

fn check_cancel_raw(cancel: Option<&Arc<std::sync::atomic::AtomicBool>>) -> bool {
    cancel
        .map(|c| c.load(Ordering::SeqCst))
        .unwrap_or(false)
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/* -------------------------------------------------------------------------- */
/* 准备导出 HTML                                                              */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreparedExport {
    export_id: String,
    doc_id: u64,
    rev: u32,
    kind: String,
    source_path: String,
    html_path: Option<String>,
    page_count: Option<u32>,
    source_page_size: Option<SourcePageSize>,
    warnings: Vec<String>,
    sheet_indexes: Option<Vec<u32>>,
}

fn validate_export_id(export_id: &str) -> Result<(), AppError> {
    if export_id.is_empty()
        || export_id.len() > 96
        || !export_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(invalid_arg("exportId 非法"));
    }
    Ok(())
}

fn load_prepared(m2: &M2Backend, export_id: &str) -> Result<PreparedExport, AppError> {
    validate_export_id(export_id)?;
    let path = cache_dir(m2).join(format!("{export_id}.json"));
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::not_found(format!(
                "导出会话不存在或已过期：{export_id}"
            )))
        }
        Err(e) => return Err(AppError::io(format!("读取导出会话失败：{e}"))),
    };
    let meta: PreparedExport = serde_json::from_str(&raw)
        .map_err(|e| AppError::parse_failed(format!("导出会话元数据损坏：{e}")))?;
    if meta.export_id != export_id {
        return Err(AppError::parse_failed("导出会话元数据不匹配"));
    }
    Ok(meta)
}

fn save_prepared(m2: &M2Backend, meta: &PreparedExport) -> Result<(), AppError> {
    let dir = ensure_cache_dir(m2)?;
    let json = serde_json::to_vec_pretty(meta)
        .map_err(|e| AppError::parse_failed(format!("序列化导出会话失败：{e}")))?;
    atomic_write_bytes(&dir.join(format!("{}.json", meta.export_id)), &json)
}

fn print_css() -> &'static str {
    r#"
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: "Source Serif 4", "Literata", "Noto Serif SC", "SimSun", serif; font-size: 10.5pt; line-height: 1.6; color: #111; }
h1, h2, h3, h4, h5, h6 { break-after: avoid; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #bbb; padding: 4px 6px; vertical-align: top; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
pre, code { font-family: "Cascadia Mono", "Consolas", "Courier New", monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
pre { background: #f5f5f5; padding: 8px; border-radius: 4px; }
img { max-width: 100%; height: auto; }
.image-page { display: flex; align-items: center; justify-content: center; min-height: 88vh; }
.image-page img { max-width: 100%; max-height: 88vh; object-fit: contain; }
.epub-chapter { break-before: page; white-space: pre-wrap; }
.epub-chapter:first-child { break-before: auto; }
"#
}

fn wrap_print_html(title: &str, body: &str) -> String {
    format!(
        "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\" /><title>{}</title><style>{}</style></head><body>{}</body></html>",
        escape_html(title),
        print_css(),
        body
    )
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// 把 Markdown 渲染结果中的本地相对图片嵌入为 data URL，避免依赖协议路由。
fn embed_local_images_in_html(html: &str, source_dir: &Path) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    let mut budget = MAX_EXPORT_HTML_BYTES;
    while let Some(pos) = rest.find("src=\"") {
        out.push_str(&rest[..pos + 5]);
        let after = &rest[pos + 5..];
        let Some(end) = after.find('"') else {
            out.push_str(after);
            return out;
        };
        let value = &after[..end];
        let lower = value.to_ascii_lowercase();
        let is_relative = !value.is_empty()
            && !lower.starts_with("data:")
            && !lower.starts_with('#')
            && !lower.starts_with("http://")
            && !lower.starts_with("https://")
            && !lower.starts_with("quire-asset")
            && !lower.starts_with("file:")
            && !lower.starts_with("//");
        if is_relative && !value.contains(':') {
            let decoded = percent_decode(value);
            if let Some(rel) = quire_office_meta::html_preview::normalize_relative_url(&decoded) {
                let clean = rel.split(['?', '#']).next().unwrap_or(&rel);
                let candidate = source_dir.join(clean);
                if let (Some(mime), Ok(bytes)) = (mime_for_path(&candidate), std::fs::read(&candidate))
                {
                    if bytes.len() as u64 <= budget {
                        budget -= bytes.len() as u64;
                        out.push_str(&format!("data:{mime};base64,{}", base64_encode(&bytes)));
                        out.push('"');
                        rest = &after[end + 1..];
                        continue;
                    }
                }
            }
        }
        out.push_str(value);
        out.push('"');
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn build_html_for_snapshot(
    snap: &quire_docs::pool::Snapshot,
    doc_id: u64,
    rev: u32,
    submitted_html: Option<String>,
    limits: &OfficeLimits,
) -> Result<String, AppError> {
    let source_path = PathBuf::from(&snap.key.canonical_path);
    let source_dir = source_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_default();
    let title = source_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Quire Export".to_string());
    match snap.kind {
        DocumentKind::Docx | DocumentKind::Xlsx | DocumentKind::Csv => {
            let html = submitted_html
                .filter(|h| !h.trim().is_empty())
                .ok_or_else(|| {
                    AppError::invalid_argument_reason(
                        "该格式需要前端提交导出 HTML（html 参数）",
                        "missingHtml",
                    )
                })?;
            if html.len() as u64 > MAX_EXPORT_HTML_BYTES {
                return Err(AppError::budget_exceeded(
                    html.len() as u64,
                    MAX_EXPORT_HTML_BYTES,
                ));
            }
            let sanitized = sanitize_html_for_print(&html, limits, doc_id, rev, false)?;
            Ok(sanitized.html)
        }
        DocumentKind::Markdown => {
            let text = quire_core::decode_text(&snap.bytes).text;
            let rendered = quire_md::render_document(&text);
            let body = embed_local_images_in_html(&rendered.html, &source_dir);
            let full = wrap_print_html(&title, &format!("<article class=\"markdown-body\">{body}</article>"));
            let sanitized = sanitize_html_for_print(&full, limits, doc_id, rev, false)?;
            Ok(sanitized.html)
        }
        DocumentKind::Text | DocumentKind::Code => {
            let text = quire_core::decode_text(&snap.bytes).text;
            let body = format!("<pre class=\"plain\">{}</pre>", escape_html(&text));
            let full = wrap_print_html(&title, &body);
            let sanitized = sanitize_html_for_print(&full, limits, doc_id, rev, false)?;
            Ok(sanitized.html)
        }
        DocumentKind::Html => {
            let text = quire_core::decode_text(&snap.bytes).text;
            let sanitized = sanitize_html_document(&text, limits, doc_id, rev)?;
            Ok(sanitized.html)
        }
        DocumentKind::Epub => {
            let book = quire_office_meta::epub::parse_epub(&snap.bytes, limits)?;
            let mut body = String::new();
            let chapter_count = book.spine.len();
            if chapter_count == 0 {
                return Err(AppError::parse_failed("EPUB 没有可导出的章节"));
            }
            for idx in 0..chapter_count {
                let chapter = quire_office_meta::epub::read_chapter_text(
                    &snap.bytes, &book, idx as u32, limits,
                )?;
                body.push_str("<section class=\"epub-chapter\">");
                body.push_str(&escape_html(chapter.text.trim_end()));
                body.push_str("</section>");
            }
            let heading = if book.title.trim().is_empty() {
                title.clone()
            } else {
                book.title.clone()
            };
            let full = wrap_print_html(&heading, &body);
            let sanitized = sanitize_html_for_print(&full, limits, doc_id, rev, false)?;
            Ok(sanitized.html)
        }
        DocumentKind::Image => {
            let ext = source_path
                .extension()
                .map(|e| e.to_string_lossy().into_owned());
            let (bytes, mime) = quire_image::display_bytes(&snap.bytes, ext.as_deref())?;
            let html_len = (bytes.len() as u64 / 3 + 1) * 4 + 1024;
            if html_len > MAX_EXPORT_HTML_BYTES {
                return Err(AppError::budget_exceeded(html_len, MAX_EXPORT_HTML_BYTES));
            }
            let body = format!(
                "<div class=\"image-page\"><img src=\"data:{};base64,{}\" alt=\"{}\" /></div>",
                mime,
                base64_encode(&bytes),
                escape_html(&title)
            );
            let full = wrap_print_html(&title, &body);
            let sanitized = sanitize_html_for_print(&full, limits, doc_id, rev, false)?;
            Ok(sanitized.html)
        }
        DocumentKind::Pptx => Err(AppError::unsupported_format_reason(
            "PPTX 暂不支持导出 PDF",
            "platformUnsupported",
        )),
        DocumentKind::Pdf => Err(AppError::invalid_argument("PDF 源不生成 HTML")),
        DocumentKind::Unknown => Err(AppError::unsupported_format("不支持的文档类型")),
    }
}

fn kind_name(kind: DocumentKind) -> String {
    match kind {
        DocumentKind::Docx => "docx",
        DocumentKind::Xlsx => "xlsx",
        DocumentKind::Csv => "csv",
        DocumentKind::Pptx => "pptx",
        DocumentKind::Markdown => "markdown",
        DocumentKind::Text => "text",
        DocumentKind::Code => "code",
        DocumentKind::Html => "html",
        DocumentKind::Epub => "epub",
        DocumentKind::Pdf => "pdf",
        DocumentKind::Image => "image",
        DocumentKind::Unknown => "unknown",
    }
    .to_string()
}

/* -------------------------------------------------------------------------- */
/* PDF 源处理                                                                 */
/* -------------------------------------------------------------------------- */

fn pdf_lookup<'a>(doc: &'a Document, mut obj: &'a Object) -> &'a Object {
    for _ in 0..16 {
        match obj {
            Object::Reference(id) => match doc.get_object(*id) {
                Ok(next) => obj = next,
                Err(_) => break,
            },
            _ => break,
        }
    }
    obj
}

fn obj_number(obj: &Object) -> Option<f64> {
    match obj {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(f) => Some(*f as f64),
        _ => None,
    }
}

fn page_media_box(doc: &Document, page_id: lopdf::ObjectId) -> Option<(f64, f64)> {
    let mut dict = match doc.get_object(page_id) {
        Ok(Object::Dictionary(d)) => d,
        _ => return None,
    };
    for _ in 0..16 {
        if let Ok(mb) = dict.get(b"MediaBox") {
            if let Object::Array(arr) = pdf_lookup(doc, mb) {
                if arr.len() == 4 {
                    let nums: Vec<f64> = arr.iter().filter_map(obj_number).collect();
                    if nums.len() == 4 {
                        let w = (nums[2] - nums[0]).abs();
                        let h = (nums[3] - nums[1]).abs();
                        if w > 0.0 && h > 0.0 {
                            return Some((w, h));
                        }
                    }
                }
            }
        }
        let parent = dict.get(b"Parent").ok()?;
        match pdf_lookup(doc, parent) {
            Object::Dictionary(d) => dict = d,
            _ => return None,
        }
    }
    None
}

fn pdf_meta(bytes: &[u8]) -> Result<(u32, Option<(f64, f64)>), AppError> {
    let doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    let pages = doc.get_pages();
    let total = pages.len() as u32;
    let size = pages.values().next().and_then(|id| page_media_box(&doc, *id));
    Ok((total, size))
}

fn pdf_page_count(bytes: &[u8]) -> Result<u32, AppError> {
    let doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 校验失败：{e}")))?;
    Ok(doc.get_pages().len() as u32)
}

fn fit_pdf_to_paper(
    bytes: &[u8],
    paper_w_pt: f64,
    paper_h_pt: f64,
    margins: MarginsPt,
    landscape: bool,
    scale: f64,
) -> Result<Vec<u8>, AppError> {
    let mut doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    let (target_w, target_h) = if landscape {
        (paper_h_pt, paper_w_pt)
    } else {
        (paper_w_pt, paper_h_pt)
    };
    let avail_w = target_w - margins.left - margins.right;
    let avail_h = target_h - margins.top - margins.bottom;
    if avail_w <= 1.0 || avail_h <= 1.0 {
        return Err(invalid_arg("页面内容区过小"));
    }
    let page_ids: Vec<lopdf::ObjectId> = doc.get_pages().values().copied().collect();
    for page_id in page_ids {
        let (src_w, src_h) = page_media_box(&doc, page_id)
            .ok_or_else(|| AppError::parse_failed("PDF 页面缺少 MediaBox"))?;
        let fit = (avail_w / src_w).min(avail_h / src_h) * scale;
        let tx = margins.left + (avail_w - src_w * fit) / 2.0;
        let ty = margins.bottom + (avail_h - src_h * fit) / 2.0;
        let mut content = Vec::new();
        content.extend_from_slice(
            format!("q\n{fit:.6} 0 0 {fit:.6} {tx:.6} {ty:.6} cm\n").as_bytes(),
        );
        let old = doc.get_page_content(page_id);
        content.extend_from_slice(&old);
        content.extend_from_slice(b"\nQ\n");
        let stream_id = doc.add_object(Stream::new(lopdf::Dictionary::new(), content));
        if let Ok(Object::Dictionary(page_dict)) = doc.get_object_mut(page_id) {
            page_dict.set("Contents", Object::Reference(stream_id));
            page_dict.set(
                "MediaBox",
                Object::Array(vec![
                    Object::Integer(0),
                    Object::Integer(0),
                    Object::Real(target_w),
                    Object::Real(target_h),
                ]),
            );
            page_dict.set(
                "CropBox",
                Object::Array(vec![
                    Object::Integer(0),
                    Object::Integer(0),
                    Object::Real(target_w),
                    Object::Real(target_h),
                ]),
            );
            page_dict.set("Rotate", Object::Integer(0));
        }
    }
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| AppError::save_failed(format!("PDF 写出失败：{e}")))?;
    Ok(out)
}

fn remap_annotations_to_pages(
    inputs: Vec<quire_pdf::pdf_annot::PdfAnnotInput>,
    plan: &RangePlan,
) -> Vec<quire_pdf::pdf_annot::PdfAnnotInput> {
    let mut out = Vec::new();
    for mut item in inputs {
        if let Some(page) = item.page {
            if let Some(pos) = plan.pages.iter().position(|p| *p == page) {
                item.page = Some((pos + 1) as u32);
                out.push(item);
            }
        }
    }
    out
}

/* -------------------------------------------------------------------------- */
/* HTML 类：WebView2 PrintToPdf                                               */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone)]
struct WebViewPrintConfig {
    page_width_in: f64,
    page_height_in: f64,
    margin_top_in: f64,
    margin_bottom_in: f64,
    margin_left_in: f64,
    margin_right_in: f64,
    landscape: bool,
    scale: f64,
    print_background: bool,
    header_footer_enabled: bool,
    header_footer_title: String,
}

impl WebViewPrintConfig {
    fn from_resolved(r: &ResolvedOptions) -> Self {
        let hf_on = r.header_footer.enabled
            || r.header_footer.show_page_numbers.unwrap_or(false);
        Self {
            page_width_in: mm_to_in(r.paper_width_pt * 25.4 / 72.0),
            page_height_in: mm_to_in(r.paper_height_pt * 25.4 / 72.0),
            margin_top_in: mm_to_in(r.margins_pt.top * 25.4 / 72.0),
            margin_bottom_in: mm_to_in(r.margins_pt.bottom * 25.4 / 72.0),
            margin_left_in: mm_to_in(r.margins_pt.left * 25.4 / 72.0),
            margin_right_in: mm_to_in(r.margins_pt.right * 25.4 / 72.0),
            landscape: r.landscape,
            scale: r.scale,
            print_background: r.print_background,
            header_footer_enabled: hf_on,
            header_footer_title: r.header_footer.title.clone().unwrap_or_default(),
        }
    }
}

#[cfg(windows)]
fn print_html_webview2_blocking(
    app: &AppHandle,
    html_path: &Path,
    out_pdf: &Path,
    cfg: &WebViewPrintConfig,
    cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
) -> Result<(), AppError> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{NavigationCompletedEventHandler, PrintToPdfCompletedHandler};
    use windows_core::{Interface, PCWSTR};

    let _ = std::fs::remove_file(out_pdf);
    let label = format!("quire-print-export-{}", unique_suffix());
    let (win_tx, win_rx) = std::sync::mpsc::channel::<Result<tauri::WebviewWindow, String>>();
    let app_main = app.clone();
    let label_main = label.clone();
    app.run_on_main_thread(move || {
        let url: tauri::Url = "about:blank"
            .parse()
            .unwrap_or_else(|_| tauri::Url::parse("about:blank").unwrap());
        let res = tauri::WebviewWindowBuilder::new(&app_main, &label_main, tauri::WebviewUrl::External(url))
            .visible(false)
            .decorations(false)
            .skip_taskbar(true)
            .inner_size(900.0, 700.0)
            .build();
        let _ = win_tx.send(res.map_err(|e| e.to_string()));
    })
    .map_err(|e| AppError::io(format!("无法调度 WebView2 隐藏窗口创建：{e}")))?;
    let window = match win_rx.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(w)) => w,
        Ok(Err(e)) => return Err(AppError::io(format!("创建隐藏 WebView2 窗口失败：{e}"))),
        Err(_) => return Err(AppError::render_timeout(15_000)),
    };
    let window_for_close = window.clone();
    let (ev_tx, ev_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let html_url = tauri::Url::from_file_path(html_path)
        .map_err(|_| AppError::invalid_argument("导出 HTML 路径无法转换为 URL"))?;
    let html_url_str = html_url.to_string();
    let out_pdf_owned = out_pdf.to_path_buf();
    let cfg_owned = cfg.clone();
    let ev_tx_with = ev_tx.clone();
    let with_res = window.with_webview(move |platform| {
        let setup = (|| -> Result<(), String> {
            let controller = platform.controller();
            let webview = unsafe { controller.CoreWebView2() }.map_err(|e| format!("CoreWebView2: {e}"))?;
            let env6 = platform
                .environment()
                .cast::<ICoreWebView2Environment6>()
                .map_err(|e| format!("ICoreWebView2Environment6: {e}"))?;
            let settings = unsafe { env6.CreatePrintSettings() }
                .map_err(|e| format!("CreatePrintSettings: {e}"))?;
            unsafe {
                settings
                    .SetPageWidth(cfg_owned.page_width_in)
                    .map_err(|e| format!("SetPageWidth: {e}"))?;
                settings
                    .SetPageHeight(cfg_owned.page_height_in)
                    .map_err(|e| format!("SetPageHeight: {e}"))?;
                settings
                    .SetOrientation(if cfg_owned.landscape {
                        COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
                    } else {
                        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
                    })
                    .map_err(|e| format!("SetOrientation: {e}"))?;
                settings
                    .SetMarginTop(cfg_owned.margin_top_in)
                    .map_err(|e| format!("SetMarginTop: {e}"))?;
                settings
                    .SetMarginBottom(cfg_owned.margin_bottom_in)
                    .map_err(|e| format!("SetMarginBottom: {e}"))?;
                settings
                    .SetMarginLeft(cfg_owned.margin_left_in)
                    .map_err(|e| format!("SetMarginLeft: {e}"))?;
                settings
                    .SetMarginRight(cfg_owned.margin_right_in)
                    .map_err(|e| format!("SetMarginRight: {e}"))?;
                settings
                    .SetScaleFactor(cfg_owned.scale)
                    .map_err(|e| format!("SetScaleFactor: {e}"))?;
                settings
                    .SetShouldPrintBackgrounds(cfg_owned.print_background)
                    .map_err(|e| format!("SetShouldPrintBackgrounds: {e}"))?;
                settings
                    .SetShouldPrintHeaderAndFooter(cfg_owned.header_footer_enabled)
                    .map_err(|e| format!("SetShouldPrintHeaderAndFooter: {e}"))?;
                if cfg_owned.header_footer_enabled {
                    let title_w: Vec<u16> = cfg_owned
                        .header_footer_title
                        .encode_utf16()
                        .chain(std::iter::once(0))
                        .collect();
                    settings
                        .SetHeaderTitle(PCWSTR::from_raw(title_w.as_ptr()))
                        .map_err(|e| format!("SetHeaderTitle: {e}"))?;
                    let empty_w: Vec<u16> = vec![0u16];
                    settings
                        .SetFooterUri(PCWSTR::from_raw(empty_w.as_ptr()))
                        .map_err(|e| format!("SetFooterUri: {e}"))?;
                }
            }

            let nav_ev_tx = ev_tx.clone();
            let print_ev_tx = ev_tx.clone();
            let out_pdf_for_cb = out_pdf_owned.clone();
            let webview_for_nav = webview.clone();
            let settings_for_print = settings.clone();
            let mut token = 0i64;
            unsafe {
                webview
                    .add_NavigationCompleted(
                        &NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
                            let ok = args
                                .as_ref()
                                .map(|a| {
                                    let mut b = windows_core::BOOL(0);
                                    a.IsSuccess(&mut b).is_ok() && b.as_bool()
                                })
                                .unwrap_or(false);
                            if !ok {
                                let _ = nav_ev_tx.send(Err("导出 HTML 页面加载失败".into()));
                                return Ok(());
                            }
                            std::thread::sleep(Duration::from_millis(300));
                            let webview7 = match webview_for_nav.cast::<ICoreWebView2_7>() {
                                Ok(w) => w,
                                Err(e) => {
                                    let _ = nav_ev_tx.send(Err(format!("ICoreWebView2_7: {e}")));
                                    return Ok(());
                                }
                            };
                            let path_w: Vec<u16> = out_pdf_for_cb
                                .to_string_lossy()
                                .encode_utf16()
                                .chain(std::iter::once(0))
                                .collect();
                            let tx_print = print_ev_tx.clone();
                            let handler = PrintToPdfCompletedHandler::create(Box::new(
                                move |_err, ok| {
                                    if ok {
                                        let _ = tx_print.send(Ok(()));
                                    } else {
                                        let _ = tx_print.send(Err(format!(
                                            "PrintToPdf 未成功（ok=false）"
                                        )));
                                    }
                                    Ok(())
                                },
                            ));
                            let res = {
                                webview7.PrintToPdf(
                                    PCWSTR::from_raw(path_w.as_ptr()),
                                    Some(&settings_for_print),
                                    &handler,
                                )
                            };
                            if let Err(e) = res {
                                let _ = nav_ev_tx.send(Err(format!("PrintToPdf 调用失败：{e}")));
                            }
                            Ok(())
                        })),
                        &mut token,
                    )
                    .map_err(|e| format!("add_NavigationCompleted: {e}"))?;
            }
            let url_w: Vec<u16> = html_url_str
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            unsafe {
                webview
                    .Navigate(PCWSTR::from_raw(url_w.as_ptr()))
                    .map_err(|e| format!("Navigate: {e}"))?;
            }
            Ok(())
        })();
        if let Err(e) = setup {
            let _ = ev_tx_with.send(Err(e));
        }
    });
    if let Err(e) = with_res {
        let _ = window_for_close.destroy();
        return Err(AppError::io(format!("访问 WebView2 失败：{e}")));
    }

    let deadline = Instant::now() + Duration::from_millis(EXPORT_TIMEOUT_MS);
    let result: Result<(), AppError>;
    loop {
        if check_cancel_raw(cancel.as_ref()) {
            result = Err(AppError::render_cancelled());
            break;
        }
        let now = Instant::now();
        if now >= deadline {
            result = Err(AppError::render_timeout(EXPORT_TIMEOUT_MS));
            break;
        }
        let wait = (deadline - now).min(Duration::from_millis(100));
        match ev_rx.recv_timeout(wait) {
            Ok(Ok(())) => {
                result = Ok(());
                break;
            }
            Ok(Err(e)) => {
                result = Err(AppError::save_failed(format!("PDF 导出失败：{e}")));
                break;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                result = Err(AppError::save_failed("PDF 导出回调通道中断"));
                break;
            }
        }
    }
    if result.is_err() {
        let _ = std::fs::remove_file(out_pdf);
    }
    let _ = window_for_close.destroy();
    result
}

#[cfg(not(windows))]
fn print_html_webview2_blocking(
    _app: &AppHandle,
    _html_path: &Path,
    _out_pdf: &Path,
    _cfg: &WebViewPrintConfig,
    _cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
) -> Result<(), AppError> {
    Err(AppError::unsupported_format_reason(
        "内置导出 PDF 仅支持 Windows",
        "platformUnsupported",
    ))
}

/* -------------------------------------------------------------------------- */
/* 写盘校验与导出主流程                                                       */
/* -------------------------------------------------------------------------- */

fn write_pdf_verified(
    target: &Path,
    bytes: &[u8],
    expected_pages: u32,
    overwrite: bool,
    register_written: bool,
) -> Result<u64, AppError> {
    if target.exists() && !overwrite {
        return Err(AppError::target_exists(target.display().to_string()));
    }
    let page_count = pdf_page_count(bytes)?;
    if page_count != expected_pages {
        return Err(AppError::save_failed(format!(
            "导出 PDF 校验失败：期望 {expected_pages} 页，实际 {page_count} 页"
        )));
    }
    atomic_write_bytes(target, bytes)?;
    if register_written {
        register_written_path(target);
    }
    Ok(bytes.len() as u64)
}

fn merge_warning(warnings: &mut Vec<String>, w: &str) {
    if !w.is_empty() && !warnings.iter().any(|x| x == w) {
        warnings.push(w.to_string());
    }
}

fn merge_warnings(warnings: &mut Vec<String>, more: &[String]) {
    for w in more {
        merge_warning(warnings, w);
    }
}

fn target_path_checked(target_path: &str) -> Result<PathBuf, AppError> {
    if target_path.trim().is_empty() {
        return Err(invalid_arg("目标路径为空"));
    }
    if target_path.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}') {
        return Err(invalid_arg("目标路径包含非法控制字符"));
    }
    let p = PathBuf::from(target_path);
    if !p.is_absolute() {
        return Err(invalid_arg("目标路径必须是绝对路径"));
    }
    let parent = p
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .map(|d| d.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    if !parent.is_dir() {
        return Err(AppError::not_found(format!(
            "目标目录不存在：{}",
            parent.display()
        )));
    }
    Ok(p)
}

#[allow(clippy::too_many_arguments)]
fn export_document_blocking(
    app: Option<&AppHandle>,
    ctx: &AppCtx,
    m2: &M2Backend,
    doc_id: u64,
    rev: u32,
    target: &Path,
    overwrite: bool,
    export_id: Option<&str>,
    options: Option<PdfExportOptions>,
    progress: Option<&Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<&Arc<std::sync::atomic::AtomicBool>>,
    cleanup_auto_prepared: bool,
) -> Result<PrintExportPdfResult, AppError> {
    let emit = |phase: &str, done: u32, total: u32| {
        if let Some(cb) = progress {
            cb(phase, done, total);
        }
    };
    emit("prepare", 0, 1);
    check_cancel(cancel)?;
    let snap = ctx.snapshot(doc_id, rev)?;
    if matches!(snap.kind, DocumentKind::Pptx) {
        return Err(AppError::unsupported_format_reason(
            "PPTX 暂不支持导出 PDF",
            "platformUnsupported",
        ));
    }
    if matches!(snap.kind, DocumentKind::Unknown) {
        return Err(AppError::unsupported_format("不支持的文档类型"));
    }
    if !cfg!(target_os = "windows") {
        return Err(AppError::unsupported_format_reason(
            "内置导出 PDF 仅支持 Windows",
            "platformUnsupported",
        ));
    }
    let resolved = resolve_options(options, snap.kind == DocumentKind::Pdf)?;
    let mut warnings: Vec<String> = Vec::new();

    if snap.kind == DocumentKind::Pdf {
        if quire_pdf::page_ops::is_encrypted(&snap.bytes) || snap.bytes.windows(8).any(|w| w == b"/Encrypt") {
            return Err(AppError::unsupported_format_reason(
                "加密 PDF 暂不支持导出",
                "encrypted",
            ));
        }
        let (total, _) = pdf_meta(&snap.bytes)?;
        let plan = parse_range_plan(&resolved.range, total)?;
        if quire_pdf::page_ops::is_signed(&snap.bytes) {
            merge_warning(&mut warnings, "signed");
        }
        emit("prepare", 1, 1);
        check_cancel(cancel)?;
        let bytes_after_slice = if plan.all {
            snap.bytes.as_ref().clone()
        } else {
            emit("slice", 0, plan.pages.len() as u32);
            let zero_based: Vec<u32> = plan.pages.iter().map(|p| p - 1).collect();
            let (out, w) = quire_pdf::page_ops::extract_pages(&snap.bytes, &zero_based)?;
            merge_warnings(&mut warnings, &w);
            emit("slice", plan.pages.len() as u32, plan.pages.len() as u32);
            out
        };
        check_cancel(cancel)?;
        emit("pdf", 0, 1);
        let mut final_bytes = if resolved.fit_pdf_to_paper {
            fit_pdf_to_paper(
                &bytes_after_slice,
                resolved.paper_width_pt,
                resolved.paper_height_pt,
                resolved.margins_pt,
                resolved.landscape,
                resolved.scale,
            )?
        } else {
            bytes_after_slice
        };
        if resolved.include_annotations {
            let annotations = crate::commands_m3_pdf_annot::annotations_for_path(m2, Path::new(&snap.key.canonical_path))?;
            if !annotations.is_empty() {
                let inputs: Vec<quire_pdf::pdf_annot::PdfAnnotInput> = annotations
                    .iter()
                    .map(crate::commands_m3_pdf_annot::to_input)
                    .collect();
                let remapped = remap_annotations_to_pages(inputs, &plan);
                if !remapped.is_empty() {
                    let (out, stats) = quire_pdf::pdf_annot::apply_annotations(
                        &final_bytes,
                        &remapped,
                        None,
                        "Quire",
                        &quire_store::now_iso_utc(),
                    )?;
                    final_bytes = out;
                    merge_warnings(&mut warnings, &stats.warnings);
                }
            }
        }
        emit("pdf", 1, 1);
        check_cancel(cancel)?;
        emit("verify", 0, plan.pages.len() as u32);
        let written = write_pdf_verified(target, &final_bytes, plan.pages.len() as u32, overwrite, cleanup_auto_prepared)?;
        emit("verify", plan.pages.len() as u32, plan.pages.len() as u32);
        return Ok(PrintExportPdfResult {
            target_path: target.display().to_string(),
            bytes: written,
            page_count: plan.pages.len() as u32,
            warnings,
        });
    }

    // HTML 类文档
    let mut auto_export_id: Option<String> = None;
    let prepared = if let Some(eid) = export_id {
        let meta = load_prepared(m2, eid)?;
        if meta.doc_id != doc_id || meta.rev != rev {
            return Err(AppError::not_found("导出会话与当前文档不匹配"));
        }
        if meta.kind != kind_name(snap.kind) {
            return Err(invalid_arg("导出会话的文档类型不匹配"));
        }
        meta
    } else {
        if matches!(snap.kind, DocumentKind::Docx | DocumentKind::Xlsx | DocumentKind::Csv) {
            return Err(AppError::invalid_argument_reason(
                "DOCX/XLSX/CSV 必须先调用 print_export_prepare 并传 exportId",
                "exportIdRequired",
            ));
        }
        let limits = OfficeLimits::default();
        let html = build_html_for_snapshot(&snap, doc_id, rev, None, &limits)?;
        let eid = format!("auto-{}", unique_suffix());
        let dir = ensure_cache_dir(m2)?;
        let html_path = dir.join(format!("{eid}.html"));
        atomic_write_bytes(&html_path, html.as_bytes())?;
        let meta = PreparedExport {
            export_id: eid.clone(),
            doc_id,
            rev,
            kind: kind_name(snap.kind),
            source_path: snap.key.canonical_path.to_string_lossy().into_owned(),
            html_path: Some(html_path.display().to_string()),
            page_count: None,
            source_page_size: None,
            warnings: Vec::new(),
            sheet_indexes: None,
        };
        save_prepared(m2, &meta)?;
        auto_export_id = Some(eid);
        meta
    };
    let html_path = PathBuf::from(
        prepared
            .html_path
            .as_deref()
            .ok_or_else(|| invalid_arg("导出会话缺少 HTML 文件"))?,
    );
    let html_len = std::fs::metadata(&html_path)
        .map_err(|e| AppError::not_found(format!("导出 HTML 不存在：{e}")))?
        .len();
    if html_len > MAX_EXPORT_HTML_BYTES {
        return Err(AppError::budget_exceeded(html_len, MAX_EXPORT_HTML_BYTES));
    }
    merge_warnings(&mut warnings, &prepared.warnings);
    emit("prepare", 1, 1);
    check_cancel(cancel)?;

    let cache = ensure_cache_dir(m2)?;
    let raw_pdf_path = cache.join(format!("work-{}.pdf", unique_suffix()));
    let app_handle = app.ok_or_else(|| AppError::io("缺少 WebView2 运行环境"))?;
    let wcfg = WebViewPrintConfig::from_resolved(&resolved);
    emit("render", 0, 1);
    let print_res = print_html_webview2_blocking(
        app_handle,
        &html_path,
        &raw_pdf_path,
        &wcfg,
        cancel.cloned(),
    );
    if let Some(eid) = auto_export_id.as_deref() {
        if cleanup_auto_prepared {
            cleanup_prepared_files(m2, eid);
        }
    }
    print_res?;
    if check_cancel_raw(cancel) {
        let _ = std::fs::remove_file(&raw_pdf_path);
        return Err(AppError::render_cancelled());
    }
    let raw_bytes = match std::fs::read(&raw_pdf_path) {
        Ok(b) => b,
        Err(e) => {
            let _ = std::fs::remove_file(&raw_pdf_path);
            return Err(AppError::save_failed(format!("读取 WebView2 输出 PDF 失败：{e}")));
        }
    };
    let _ = std::fs::remove_file(&raw_pdf_path);
    let raw_total = pdf_page_count(&raw_bytes)?;
    if raw_total == 0 {
        return Err(AppError::parse_failed("WebView2 未生成任何页面"));
    }
    emit("render", 1, 1);
    let plan = parse_range_plan(&resolved.range, raw_total)?;
    check_cancel(cancel)?;
    let final_bytes = if plan.all {
        raw_bytes
    } else {
        emit("slice", 0, plan.pages.len() as u32);
        let zero_based: Vec<u32> = plan.pages.iter().map(|p| p - 1).collect();
        let (out, w) = quire_pdf::page_ops::extract_pages(&raw_bytes, &zero_based)?;
        merge_warnings(&mut warnings, &w);
        emit("slice", plan.pages.len() as u32, plan.pages.len() as u32);
        out
    };
    emit("pdf", 0, plan.pages.len() as u32);
    check_cancel(cancel)?;
    emit("verify", 0, plan.pages.len() as u32);
    let written = write_pdf_verified(target, &final_bytes, plan.pages.len() as u32, overwrite, cleanup_auto_prepared)?;
    emit("pdf", plan.pages.len() as u32, plan.pages.len() as u32);
    emit("verify", plan.pages.len() as u32, plan.pages.len() as u32);
    Ok(PrintExportPdfResult {
        target_path: target.display().to_string(),
        bytes: written,
        page_count: plan.pages.len() as u32,
        warnings,
    })
}

fn cleanup_prepared_files(m2: &M2Backend, export_id: &str) {
    let dir = cache_dir(m2);
    let _ = std::fs::remove_file(dir.join(format!("{export_id}.html")));
    let _ = std::fs::remove_file(dir.join(format!("{export_id}.json")));
}

/* -------------------------------------------------------------------------- */
/* 公开 impl（供命令与测试使用）                                               */
/* -------------------------------------------------------------------------- */

#[allow(clippy::too_many_arguments)]
pub async fn print_export_prepare_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    html: Option<String>,
    sheet_indexes: Option<Vec<u32>>,
    progress: Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
) -> Result<PrintExportPrepareResult, AppError> {
    tokio::task::spawn_blocking(move || {
        let emit = |phase: &str, done: u32, total: u32| {
            if let Some(cb) = &progress {
                cb(phase, done, total);
            }
        };
        emit("prepare", 0, 1);
        if !cfg!(target_os = "windows") {
            return Err(AppError::unsupported_format_reason(
                "内置导出 PDF 仅支持 Windows",
                "platformUnsupported",
            ));
        }
        check_cancel(cancel.as_ref())?;
        let snap = ctx.snapshot(doc_id, rev)?;
        if matches!(snap.kind, DocumentKind::Pptx) {
            return Err(AppError::unsupported_format_reason(
                "PPTX 暂不支持导出 PDF",
                "platformUnsupported",
            ));
        }
        if matches!(snap.kind, DocumentKind::Unknown) {
            return Err(AppError::unsupported_format("不支持的文档类型"));
        }
        let dir = ensure_cache_dir(&m2)?;
        let export_id = format!("px-{}", unique_suffix());
        let mut warnings: Vec<String> = Vec::new();
        let (page_count, source_page_size, html_path, stored_warnings) =
            if snap.kind == DocumentKind::Pdf {
                if quire_pdf::page_ops::is_encrypted(&snap.bytes)
                    || snap.bytes.windows(8).any(|w| w == b"/Encrypt")
                {
                    return Err(AppError::unsupported_format_reason(
                        "加密 PDF 暂不支持导出",
                        "encrypted",
                    ));
                }
                let (total, size_pt) = pdf_meta(&snap.bytes)?;
                let size_mm = size_pt.map(|(w, h)| SourcePageSize {
                    width_mm: w * 25.4 / 72.0,
                    height_mm: h * 25.4 / 72.0,
                });
                if quire_pdf::page_ops::is_signed(&snap.bytes) {
                    merge_warning(&mut warnings, "signed");
                }
                (Some(total), size_mm, None, warnings)
            } else {
                let limits = OfficeLimits::default();
                let html_out = build_html_for_snapshot(&snap, doc_id, rev, html, &limits)?;
                if html_out.len() as u64 > MAX_EXPORT_HTML_BYTES {
                    return Err(AppError::budget_exceeded(
                        html_out.len() as u64,
                        MAX_EXPORT_HTML_BYTES,
                    ));
                }
                check_cancel(cancel.as_ref())?;
                let html_path = dir.join(format!("{export_id}.html"));
                atomic_write_bytes(&html_path, html_out.as_bytes())?;
                (None, None, Some(html_path.display().to_string()), warnings)
            };
        let meta = PreparedExport {
            export_id: export_id.clone(),
            doc_id,
            rev,
            kind: kind_name(snap.kind),
            source_path: snap.key.canonical_path.to_string_lossy().into_owned(),
            html_path,
            page_count,
            source_page_size: source_page_size.clone(),
            warnings: stored_warnings.clone(),
            sheet_indexes,
        };
        if let Err(e) = save_prepared(&m2, &meta) {
            cleanup_prepared_files(&m2, &export_id);
            return Err(e);
        }
        if let Err(e) = check_cancel(cancel.as_ref()) {
            cleanup_prepared_files(&m2, &export_id);
            return Err(e);
        }
        emit("prepare", 1, 1);
        Ok(PrintExportPrepareResult {
            export_id,
            page_count,
            source_page_size,
            warnings: stored_warnings,
        })
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("后台任务异常：{e}")))?
}

#[allow(clippy::too_many_arguments)]
pub async fn print_export_pdf_impl(
    app: Option<AppHandle>,
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    overwrite_existing: Option<bool>,
    export_id: Option<String>,
    options: Option<PdfExportOptions>,
    progress: Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
) -> Result<PrintExportPdfResult, AppError> {
    tokio::task::spawn_blocking(move || {
        let target = target_path_checked(&target_path)?;
        let overwrite = overwrite_existing.unwrap_or(false);
        if target.exists() && !overwrite {
            return Err(AppError::target_exists(target_path.clone()));
        }
        export_document_blocking(
            app.as_ref(),
            &ctx,
            &m2,
            doc_id,
            rev,
            &target,
            overwrite,
            export_id.as_deref(),
            options,
            progress.as_ref(),
            cancel.as_ref(),
            true,
        )
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("后台任务异常：{e}")))?
}

pub async fn print_export_preview_impl(
    app: Option<AppHandle>,
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    export_id: String,
    options: Option<PdfExportOptions>,
    progress: Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>>,
    cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
) -> Result<PrintExportPreviewResult, AppError> {
    tokio::task::spawn_blocking(move || {
        let meta = load_prepared(&m2, &export_id)?;
        let dir = ensure_cache_dir(&m2)?;
        let preview_path = dir.join(format!("preview-{}.pdf", meta.export_id));
        if let Some(html_path) = &meta.html_path {
            let _ = html_path;
        }
        let res = export_document_blocking(
            app.as_ref(),
            &ctx,
            &m2,
            meta.doc_id,
            meta.rev,
            &preview_path,
            true,
            Some(&meta.export_id),
            options,
            progress.as_ref(),
            cancel.as_ref(),
            false,
        )?;
        Ok(PrintExportPreviewResult {
            preview_path: preview_path.display().to_string(),
            page_count: res.page_count,
            bytes: res.bytes,
        })
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("后台任务异常：{e}")))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintThumbnail {
    pub page: u32,
    pub path: String,
}

/// Render real page thumbnails of the generated preview PDF (used by the print dialog page strip).
pub async fn print_export_thumbnails_impl(
    m2: Arc<M2Backend>,
    export_id: String,
    max_pages: Option<u32>,
) -> Result<Vec<PrintThumbnail>, AppError> {
    tokio::task::spawn_blocking(move || {
        let meta = load_prepared(&m2, &export_id)?;
        let dir = ensure_cache_dir(&m2)?;
        let preview_path = dir.join(format!("preview-{}.pdf", meta.export_id));
        if !preview_path.is_file() {
            return Err(AppError::not_found("预览尚未生成"));
        }
        let bytes = std::fs::read(&preview_path)
            .map_err(|e| AppError::io(format!("读取预览 PDF 失败：{e}")))?;
        let total = quire_pdf::page_count(&bytes)
            .map_err(|e| AppError::parse_failed(format!("预览 PDF 解析失败：{e}")))?;
        let limit = max_pages.unwrap_or(24).clamp(1, 48) as usize;
        let count = total.min(limit);
        let mut out = Vec::with_capacity(count);
        for page in 0..count {
            let png = quire_pdf::render_page_png(&bytes, page, 0.32)
                .map_err(|e| AppError::parse_failed(format!("缩略图渲染失败：{e}")))?;
            let thumb_path = dir.join(format!("thumb-{}-{}.png", meta.export_id, page + 1));
            std::fs::write(&thumb_path, &png)
                .map_err(|e| AppError::save_failed(format!("缩略图写入失败：{e}")))?;
            out.push(PrintThumbnail {
                page: page as u32 + 1,
                path: thumb_path.display().to_string(),
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("后台任务异常：{e}")))?
}

/// Send the generated preview PDF to the system's default print handler.
fn print_source_path(prepared_html: Option<&str>, preview_path: &Path) -> Result<PathBuf, AppError> {
    if let Some(raw) = prepared_html {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let html = PathBuf::from(trimmed);
            if html.is_file() {
                return Ok(html);
            }
        }
    }
    if preview_path.is_file() {
        return Ok(preview_path.to_path_buf());
    }
    Err(AppError::not_found("打印源文件不存在，请重新打开打印预览"))
}

/// Keep the temporary system-print window alive while the native print dialog is open,
/// then destroy it as soon as the dialog closes so no stray "打印 - Quire" window remains.
#[cfg(windows)]
fn spawn_print_window_cleanup(window: tauri::WebviewWindow, raw_hwnd: usize) {
    use std::time::{Duration, Instant};

    #[link(name = "user32")]
    unsafe extern "system" {
        fn IsWindow(hwnd: *mut core::ffi::c_void) -> i32;
        fn IsWindowEnabled(hwnd: *mut core::ffi::c_void) -> i32;
    }

    std::thread::spawn(move || {
        let hwnd = raw_hwnd as *mut core::ffi::c_void;
        if hwnd.is_null() {
            let _ = window.destroy();
            return;
        }
        // ShowPrintUI returns once the modal system dialog is shown; the owner window is
        // disabled while it is open. Allow a short grace window in case the dialog was
        // already dismissed immediately.
        let mut saw_dialog = false;
        let show_deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < show_deadline {
            unsafe {
                if IsWindow(hwnd) == 0 {
                    return;
                }
                if IsWindowEnabled(hwnd) == 0 {
                    saw_dialog = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(60));
        }
        if saw_dialog {
            // Wait for the dialog to be dismissed (owner re-enabled) or the window to be destroyed.
            let close_deadline = Instant::now() + Duration::from_secs(3600);
            while Instant::now() < close_deadline {
                unsafe {
                    if IsWindow(hwnd) == 0 {
                        return;
                    }
                    if IsWindowEnabled(hwnd) != 0 {
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let _ = window.destroy();
    });
}

#[cfg(windows)]
fn print_system_webview2_blocking(app: &AppHandle, source: &Path) -> Result<(), AppError> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::NavigationCompletedEventHandler;
    use windows_core::Interface;

    let url = tauri::Url::from_file_path(source)
        .or_else(|_| tauri::Url::from_file_path(std::fs::canonicalize(source).map_err(|_| ())?))
        .map_err(|_| AppError::invalid_argument("打印源文件路径无法转换为 URL"))?;
    let label = format!("quire-system-print-{}", unique_suffix());
    let (win_tx, win_rx) = std::sync::mpsc::channel::<Result<tauri::WebviewWindow, String>>();
    let app_main = app.clone();
    let label_main = label.clone();
    app.run_on_main_thread(move || {
        let res = tauri::WebviewWindowBuilder::new(&app_main, &label_main, tauri::WebviewUrl::External(url))
            .title("打印 - Quire")
            .visible(true)
            .inner_size(960.0, 760.0)
            .build();
        let _ = win_tx.send(res.map_err(|e| e.to_string()));
    })
    .map_err(|e| AppError::io(format!("无法调度 WebView2 打印窗口创建：{e}")))?;
    let window = match win_rx.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(w)) => w,
        Ok(Err(e)) => return Err(AppError::io(format!("创建打印窗口失败：{e}"))),
        Err(_) => return Err(AppError::render_timeout(15_000)),
    };
    let window_for_close = window.clone();
    let raw_hwnd = window
        .hwnd()
        .map(|h| h.0 as *mut core::ffi::c_void as usize)
        .unwrap_or(0);
    let (ev_tx, ev_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let ev_tx_with = ev_tx.clone();
    let with_res = window.with_webview(move |platform| {
        let setup = (|| -> Result<(), String> {
            let controller = platform.controller();
            let webview = unsafe { controller.CoreWebView2() }.map_err(|e| format!("CoreWebView2: {e}"))?;
            let webview16 = webview
                .cast::<ICoreWebView2_16>()
                .map_err(|e| format!("当前 WebView2 运行时不支持系统打印（ICoreWebView2_16）：{e}"))?;
            let tx_nav = ev_tx.clone();
            let webview16_for_nav = webview16.clone();
            let mut token = 0i64;
            unsafe {
                webview
                    .add_NavigationCompleted(
                        &NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
                            let ok = args
                                .as_ref()
                                .map(|a| {
                                    let mut b = windows_core::BOOL(0);
                                    a.IsSuccess(&mut b).is_ok() && b.as_bool()
                                })
                                .unwrap_or(false);
                            if !ok {
                                let _ = tx_nav.send(Err("打印文档加载失败".into()));
                                return Ok(());
                            }
                            std::thread::sleep(Duration::from_millis(300));
                            match webview16_for_nav
                                .ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)
                            {
                                Ok(()) => {
                                    let _ = tx_nav.send(Ok(()));
                                }
                                Err(e) => {
                                    let _ = tx_nav.send(Err(format!("调起系统打印对话框失败：{e}")));
                                }
                            }
                            Ok(())
                        })),
                        &mut token,
                    )
                    .map_err(|e| format!("add_NavigationCompleted: {e}"))?;
            }
            Ok(())
        })();
        if let Err(e) = setup {
            let _ = ev_tx_with.send(Err(e));
        }
    });
    if let Err(e) = with_res {
        let _ = window_for_close.destroy();
        return Err(AppError::io(format!("访问 WebView2 失败：{e}")));
    }
    // ShowPrintUI 返回时系统打印对话框已打开；保持临时窗口直到对话框关闭（打印或取消）后立即销毁。
    match ev_rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Ok(())) => {
            spawn_print_window_cleanup(window_for_close, raw_hwnd);
            Ok(())
        }
        Ok(Err(e)) => {
            let _ = window_for_close.destroy();
            Err(AppError::io(format!("系统打印失败：{e}")))
        }
        Err(_) => {
            let _ = window_for_close.destroy();
            Err(AppError::io("系统打印超时：未收到打印页面加载完成回调"))
        }
    }
}

pub async fn print_export_print_impl(
    app: &AppHandle,
    m2: Arc<M2Backend>,
    export_id: String,
) -> Result<(), AppError> {
    let meta = load_prepared(&m2, &export_id)?;
    let dir = ensure_cache_dir(&m2)?;
    let preview_path = dir.join(format!("preview-{}.pdf", meta.export_id));
    let source = print_source_path(meta.html_path.as_deref(), &preview_path)?;
    #[cfg(windows)]
    {
        print_system_webview2_blocking(app, &source)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, source);
        Err(AppError::unsupported_format("当前平台不支持系统打印"))
    }
}

/* -------------------------------------------------------------------------- */
/* Tauri commands                                                             */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub async fn print_export_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
    html: Option<String>,
    sheet_indexes: Option<Vec<u32>>,
    request_id: Option<String>,
) -> Result<PrintExportPrepareResult, AppError> {
    let backend = m2.backend()?;
    let cancel = request_id.as_ref().map(|rid| backend.cancels.register(rid));
    let progress = make_progress(app.clone(), request_id.clone());
    let res = print_export_prepare_impl(
        state.ctx(),
        backend.clone(),
        doc_id,
        rev,
        html,
        sheet_indexes,
        progress,
        cancel,
    )
    .await;
    if let Some(rid) = request_id.as_ref() {
        backend.cancels.remove(rid);
    }
    res
}

#[tauri::command]
pub async fn print_export_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    overwrite_existing: Option<bool>,
    export_id: Option<String>,
    request_id: Option<String>,
    options: Option<PdfExportOptions>,
) -> Result<PrintExportPdfResult, AppError> {
    let backend = m2.backend()?;
    let cancel = request_id.as_ref().map(|rid| backend.cancels.register(rid));
    let progress = make_progress(app.clone(), request_id.clone());
    let res = print_export_pdf_impl(
        Some(app),
        state.ctx(),
        backend.clone(),
        doc_id,
        rev,
        target_path,
        overwrite_existing,
        export_id,
        options,
        progress,
        cancel,
    )
    .await;
    if let Some(rid) = request_id.as_ref() {
        backend.cancels.remove(rid);
    }
    res
}

#[tauri::command]
pub async fn print_export_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    export_id: String,
    options: Option<PdfExportOptions>,
    request_id: Option<String>,
) -> Result<PrintExportPreviewResult, AppError> {
    let backend = m2.backend()?;
    let cancel = request_id.as_ref().map(|rid| backend.cancels.register(rid));
    let progress = make_progress(app.clone(), request_id.clone());
    let res = print_export_preview_impl(
        Some(app),
        state.ctx(),
        backend.clone(),
        export_id,
        options,
        progress,
        cancel,
    )
    .await;
    if let Some(rid) = request_id.as_ref() {
        backend.cancels.remove(rid);
    }
    res
}

#[tauri::command]
pub async fn print_export_cancel(
    m2: State<'_, M2State>,
    request_id: String,
) -> Result<PrintExportCancelResult, AppError> {
    let backend = m2.backend()?;
    let cancelled = backend.cancels.cancel(&request_id);
    Ok(PrintExportCancelResult { cancelled })
}

#[tauri::command]
pub async fn print_export_thumbnails(
    m2: State<'_, M2State>,
    export_id: String,
    max_pages: Option<u32>,
) -> Result<Vec<PrintThumbnail>, AppError> {
    print_export_thumbnails_impl(m2.backend()?, export_id, max_pages).await
}

#[tauri::command]
pub async fn print_export_print(
    app: AppHandle,
    m2: State<'_, M2State>,
    export_id: String,
) -> Result<(), AppError> {
    print_export_print_impl(&app, m2.backend()?, export_id).await
}

fn make_progress(
    app: AppHandle,
    request_id: Option<String>,
) -> Option<Arc<dyn Fn(&str, u32, u32) + Send + Sync>> {
    let rid = request_id?;
    Some(Arc::new(move |phase: &str, done: u32, total: u32| {
        let _ = app.emit(
            "quire://task-progress",
            serde_json::json!({ "requestId": rid, "phase": phase, "done": done, "total": total }),
        );
    }))
}

/* -------------------------------------------------------------------------- */
/* reveal_in_folder                                                           */
/* -------------------------------------------------------------------------- */

fn is_reserved_device_component(comp: &str) -> bool {
    let upper = comp.trim_end_matches([' ', '.']).to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    matches!(stem, "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

fn validate_reveal_path(path: &str) -> Result<PathBuf, AppError> {
    let not_allowed = |msg: &str| AppError::invalid_argument_reason(msg, "pathNotAllowed");
    if path.trim().is_empty() {
        return Err(not_allowed("路径为空"));
    }
    if path.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}') {
        return Err(not_allowed("路径包含控制字符"));
    }
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(not_allowed("必须是绝对路径"));
    }
    let lower = path.replace('/', "\\");
    if lower.starts_with("\\\\?\\") || lower.starts_with("\\\\.\\") {
        return Err(not_allowed("不接受 Windows 设备路径"));
    }
    for comp in p.components() {
        if let Component::Normal(os) = comp {
            let s = os.to_string_lossy();
            if s.contains(':') || is_reserved_device_component(&s) {
                return Err(not_allowed("路径包含设备名或非法组件"));
            }
        }
    }
    let meta = match std::fs::symlink_metadata(p) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::not_found(format!("文件已不存在：{path}")));
        }
        Err(e) => return Err(AppError::io(format!("无法访问文件：{e}"))),
    };
    if !meta.is_file() {
        return Err(AppError::not_found(format!("文件已不存在：{path}")));
    }
    let canonical = std::fs::canonicalize(p)
        .map_err(|e| AppError::io(format!("无法解析路径：{e}")))?;
    Ok(canonical)
}

fn reveal_allowed(m2: &M2Backend, canonical: &Path) -> Result<bool, AppError> {
    if crate::commands_v40_create::is_written_path(canonical) {
        return Ok(true);
    }
    let s = canonical.display().to_string();
    let in_library = m2
        .library
        .with_conn(|conn| quire_store::identity::find_by_path(conn, &s))?;
    Ok(in_library.is_some())
}

#[cfg(windows)]
fn shell_reveal_in_folder(canonical: &Path) -> Result<(), AppError> {
    use core::ffi::c_void;
    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(pszpath: *const u16) -> *mut c_void;
        fn ILFree(pidl: *mut c_void);
        fn SHOpenFolderAndSelectItems(
            pidlfolder: *const c_void,
            cidl: u32,
            apidl: *const *const c_void,
            dwflags: u32,
        ) -> i32;
    }
    let wide: Vec<u16> = canonical
        .as_os_str()
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let pidl = unsafe { ILCreateFromPathW(wide.as_ptr()) };
    if pidl.is_null() {
        return Err(AppError::io("无法解析文件路径以在文件夹中显示"));
    }
    let hr = unsafe { SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0) };
    unsafe { ILFree(pidl) };
    if hr < 0 {
        return Err(AppError::io(format!(
            "无法打开文件夹（HRESULT 0x{:08X}）",
            hr as u32
        )));
    }
    Ok(())
}

#[cfg(not(windows))]
fn shell_reveal_in_folder(_canonical: &Path) -> Result<(), AppError> {
    Err(AppError::unsupported_format_reason(
        "仅在 Windows 支持在文件夹中显示",
        "platformUnsupported",
    ))
}

pub async fn reveal_in_folder_impl(
    m2: Arc<M2Backend>,
    path: String,
) -> Result<RevealInFolderResult, AppError> {
    if !cfg!(target_os = "windows") {
        return Err(AppError::unsupported_format_reason(
            "仅在 Windows 支持在文件夹中显示",
            "platformUnsupported",
        ));
    }
    tokio::task::spawn_blocking(move || {
        let canonical = validate_reveal_path(&path)?;
        if !reveal_allowed(&m2, &canonical)? {
            return Err(AppError::invalid_argument_reason(
                "只能定位书库中的文档或本次保存、导出的文件",
                "pathNotAllowed",
            ));
        }
        shell_reveal_in_folder(&canonical)?;
        Ok(RevealInFolderResult { revealed: true })
    })
    .await
    .map_err(|e| AppError::io(format!("后台任务异常：{e}")))?
}

#[tauri::command]
pub async fn reveal_in_folder(
    m2: State<'_, M2State>,
    path: String,
) -> Result<RevealInFolderResult, AppError> {
    let backend = m2.backend()?;
    reveal_in_folder_impl(backend, path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_defaults_and_validation() {
        let r = resolve_options(None, false).unwrap();
        assert_eq!(r.paper_width_pt, mm_to_pt(210.0));
        assert_eq!(r.paper_height_pt, mm_to_pt(297.0));
        assert!(!r.landscape);
        assert_eq!(r.margins_pt.top, mm_to_pt(20.0));
        assert!(!r.include_annotations);
        assert!(!r.fit_pdf_to_paper);
        assert_eq!(r.scale, 1.0);
        assert!(r.print_background);
        assert!(!r.header_footer.enabled);

        let pdf_default = resolve_options(None, true).unwrap();
        assert!(pdf_default.include_annotations);

        assert!(resolve_options(Some(PdfExportOptions { scale: Some(0.05), ..Default::default() }), false).is_err());
        assert!(resolve_options(Some(PdfExportOptions { scale: Some(2.5), ..Default::default() }), false).is_err());
        assert!(resolve_options(Some(PdfExportOptions { paper_size: Some("tabloid".into()), ..Default::default() }), false).is_err());
        assert!(resolve_options(Some(PdfExportOptions { orientation: Some("diagonal".into()), ..Default::default() }), false).is_err());
        let landscape = resolve_options(Some(PdfExportOptions { paper_size: Some("a4".into()), orientation: Some("landscape".into()), ..Default::default() }), false).unwrap();
        assert!(landscape.landscape);
        assert!(resolve_options(Some(PdfExportOptions { margins: Some(MarginsSetting::Mm(PdfMargins { top_mm: 200.0, bottom_mm: 200.0, left_mm: 10.0, right_mm: 10.0 })), ..Default::default() }), false).is_err());
    }

    #[test]
    fn range_parsing_valid_and_invalid() {
        assert_eq!(parse_pages_spec("2-5, 8", Some(10)).unwrap(), vec![2, 3, 4, 5, 8]);
        assert_eq!(parse_pages_spec("3, 1-2, 3", Some(3)).unwrap(), vec![1, 2, 3]);
        assert!(parse_pages_spec("", Some(3)).is_err());
        assert!(parse_pages_spec("0", Some(3)).is_err());
        assert!(parse_pages_spec("5-2", Some(3)).is_err());
        assert!(parse_pages_spec("abc", Some(3)).is_err());
        assert!(parse_pages_spec("1-2-3", Some(3)).is_err());
        assert!(parse_pages_spec("4", Some(3)).is_err());
        assert!(parse_pages_spec("2-4", Some(3)).is_err());
        assert!(parse_pages_spec(",2", Some(3)).is_err());
        let plan = parse_range_plan(&PdfExportRange::Pages { pages: "1-3".into() }, 3).unwrap();
        assert!(plan.all);
        assert_eq!(plan.pages, vec![1, 2, 3]);
        let plan = parse_range_plan(&PdfExportRange::Current { current_page: 2 }, 3).unwrap();
        assert!(!plan.all);
        assert_eq!(plan.pages, vec![2]);
        assert!(parse_range_plan(&PdfExportRange::Current { current_page: 4 }, 3).is_err());
        let err = parse_range_plan(&PdfExportRange::Current { current_page: 0 }, 3).unwrap_err();
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "INVALID_ARGUMENT");
        assert_eq!(v["details"]["reason"], "invalidPageRange");
    }

    #[test]
    fn options_json_contract_shape() {
        let raw = r#"{
            "range": {"kind":"pages","pages":"2-5, 8"},
            "paperSize":"a4",
            "customPaper":null,
            "orientation":"landscape",
            "margins":{"topMm":10,"bottomMm":12,"leftMm":14,"rightMm":16},
            "includeAnnotations":true,
            "fitPdfToPaper":true,
            "scale":1.25,
            "printBackground":false,
            "headerFooter":{"enabled":true,"title":"报告","showPageNumbers":true}
        }"#;
        let opts: PdfExportOptions = serde_json::from_str(raw).unwrap();
        let r = resolve_options(Some(opts), true).unwrap();
        assert!(r.landscape);
        assert_eq!(r.range, PdfExportRange::Pages { pages: "2-5, 8".into() });
        assert_eq!(r.scale, 1.25);
        assert!(!r.print_background);
        assert_eq!(r.header_footer.title.as_deref(), Some("报告"));
        let margins_source: PdfExportOptions = serde_json::from_str(r#"{"margins":"source"}"#).unwrap();
        assert!(matches!(margins_source.margins, Some(MarginsSetting::Named(_))));
        assert_eq!(resolve_options(Some(margins_source), true).unwrap().margins_pt.left, 0.0);
    }

    #[test]
    fn reveal_path_validation_rules() {
        let dir = std::env::temp_dir().join(format!("quire-b14-reveal-{}", unique_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("hello.txt");
        std::fs::write(&file, b"hi").unwrap();
        let canonical = validate_reveal_path(&file.display().to_string()).unwrap();
        assert_eq!(canonical, std::fs::canonicalize(&file).unwrap());
        assert!(validate_reveal_path("relative/hello.txt").is_err());
        assert!(validate_reveal_path("").is_err());
        let err = validate_reveal_path(&format!("{}\n", file.display())).unwrap_err();
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["details"]["reason"], "pathNotAllowed");
        assert!(validate_reveal_path("\\\\?\\C:\\Windows\\win.ini").is_err());
        assert!(validate_reveal_path("C:\\dev\\con\\x.txt").is_err());
        let missing = dir.join("missing.txt");
        let err = validate_reveal_path(&missing.display().to_string()).unwrap_err();
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "NOT_FOUND");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn embed_local_images_replaces_relative_src() {
        let dir = std::env::temp_dir().join(format!("quire-b14-mdimg-{}", unique_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.png"), [137u8, 80, 78, 71]).unwrap();
        let out = embed_local_images_in_html("<p><img src=\"a.png\"></p><img src=\"https://x/y.png\">", &dir);
        assert!(out.contains("src=\"data:image/png;base64,"));
        assert!(out.contains("https://x/y.png"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn print_source_prefers_prepared_html_and_falls_back_to_preview_pdf() {
        let dir = std::env::temp_dir().join(format!("quire-print-src-{}", unique_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let html = dir.join("doc.html");
        let pdf = dir.join("preview.pdf");
        // 1) 只有预览 PDF 时使用 PDF。
        std::fs::write(&pdf, b"%PDF-1.4\n").unwrap();
        assert_eq!(print_source_path(None, &pdf).unwrap(), pdf);
        assert_eq!(print_source_path(Some(""), &pdf).unwrap(), pdf);
        // 2) 准备阶段存在 HTML 时优先 HTML（DOCX/XLSX 编辑内容）。
        std::fs::write(&html, "<html></html>").unwrap();
        assert_eq!(print_source_path(Some(html.to_str().unwrap()), &pdf).unwrap(), html);
        // 3) HTML 路径失效则回退到 PDF。
        std::fs::remove_file(&html).unwrap();
        assert_eq!(print_source_path(Some(html.to_str().unwrap()), &pdf).unwrap(), pdf);
        // 4) 两者均缺失给出明确错误。
        std::fs::remove_file(&pdf).unwrap();
        let err = print_source_path(Some(html.to_str().unwrap()), &pdf).unwrap_err();
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["code"], "NOT_FOUND");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
