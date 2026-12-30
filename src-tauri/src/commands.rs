//! 前端能调用的 Tauri 命令（旧命令兼容层 + 双模 `open_document` / `release_document`）。
//!
//! M1-T4 约定：
//! - 旧前端（`src/platform.ts` 里的既有调用）**参数与返回格式保持不变**，但全部改为 `async`
//!   薄包装，内部委托给 `DocSnapshotStore` / `RenderPool` / `quire_core::decode_text`；
//!   每次调用输出一条 deprecation 日志（不记录文档内容）。
//! - 新前端用 `tabId` / `rev` 调同名命令时，走 `commands_v2` 的 v2 返回结构与 `AppError`
//!   错误体；旧调用（缺 `tabId` / `rev`）仍返回旧格式，错误仍是字符串。
//! - 旧命令若原来返回字符串错误，继续返回字符串（内容附带错误码便于排查）。

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use serde::ser::Serializer;
use tauri::State;
use tauri::ipc::Response;

use quire_core::{AppError, DocId, DocumentKind, ErrorCode, ExtensionStatus, OutlineNode, Rev};
use quire_pdf::engine::{BitmapFormat, RenderRequest, Rotation};

use crate::associations;
use crate::commands_v2::{self, render_bitmap};
use crate::state::{AppCtx, AppState};

/// 旧命令继续以字符串返回错误；v2 命令返回 `AppError` JSON。双模命令统一用这个错误类型。
pub enum CommandError {
    App(AppError),
    Legacy(String),
}

impl Serialize for CommandError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            CommandError::App(err) => err.serialize(serializer),
            CommandError::Legacy(message) => serializer.serialize_str(message),
        }
    }
}

impl From<AppError> for CommandError {
    fn from(err: AppError) -> Self {
        CommandError::App(err)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub exe: String,
    pub platform: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownHtml {
    pub html: String,
    pub outline: Vec<OutlineNode>,
    pub blocked_images: usize,
    pub blocked_links: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPayload {
    pub text: String,
    pub encoding: String,
    pub encoding_label: String,
    pub certain: bool,
}

/// 旧版前端 `open_document` 返回结构（与改造前 `quire_docs::OpenedDocument` 字段逐字一致）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyOpenedDocument {
    pub path: String,
    pub name: String,
    pub kind: DocumentKind,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    pub doc_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_sizes: Option<Vec<LegacyPageSize>>,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct LegacyPageSize {
    pub width: f32,
    pub height: f32,
}

fn deprecation_log(command: &str) {
    eprintln!(
        "[quire][deprecated] 旧命令 {command} 仍被调用；前端完成 M1 切换后会移除兼容层"
    );
}

fn code_str(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::FileTooLarge => "FILE_TOO_LARGE",
        ErrorCode::UnsupportedFormat => "UNSUPPORTED_FORMAT",
        ErrorCode::ParseFailed => "PARSE_FAILED",
        ErrorCode::RenderTimeout => "RENDER_TIMEOUT",
        ErrorCode::BudgetExceeded => "BUDGET_EXCEEDED",
        ErrorCode::SnapshotGone => "SNAPSHOT_GONE",
        ErrorCode::RenderCancelled => "RENDER_CANCELLED",
        ErrorCode::IoError => "IO_ERROR",
        ErrorCode::EncodingError => "ENCODING_ERROR",
        ErrorCode::InvalidArgument => "INVALID_ARGUMENT",
        ErrorCode::Conflict => "CONFLICT",
        ErrorCode::SaveFailed => "SAVE_FAILED",
        ErrorCode::ReadOnly => "READ_ONLY",
        ErrorCode::DiskFull => "DISK_FULL",
        ErrorCode::TargetExists => "TARGET_EXISTS",
        ErrorCode::NotFound => "NOT_FOUND",
        ErrorCode::DbError => "DB_ERROR",
        ErrorCode::IndexNotReady => "INDEX_NOT_READY",
        ErrorCode::XlsxValidationFailed => "XLSX_VALIDATION_FAILED",
        ErrorCode::XlsxFeatureRisk => "XLSX_FEATURE_RISK",
        ErrorCode::PdfSigned => "PDF_SIGNED",
        ErrorCode::PdfAnnotationValidationFailed => "PDF_ANNOTATION_VALIDATION_FAILED",
        ErrorCode::DocxReadOnlyNode => "DOCX_READ_ONLY_NODE",
        ErrorCode::DocxValidationFailed => "DOCX_VALIDATION_FAILED",
        ErrorCode::DocxFeatureRisk => "DOCX_FEATURE_RISK",
        ErrorCode::CsvValidationFailed => "CSV_VALIDATION_FAILED",
        ErrorCode::TagExists => "TAG_EXISTS",
        ErrorCode::EditLeaseConflict => "EDIT_LEASE_CONFLICT",
        ErrorCode::EpubResourceDenied => "EPUB_RESOURCE_DENIED",
        ErrorCode::ImageTooLarge => "IMAGE_TOO_LARGE",
    }
}

/// 旧接口的字符串错误：中文短句 + 错误码，便于排查。
fn legacy_error_string(err: AppError) -> String {
    let payload = err.to_payload();
    format!("{}（{}）", payload.message, code_str(payload.code))
}

/// FNV-1a 64 位哈希（16 位小写 hex），与改造前 `quire-docs` 的 `fingerprint` 算法一致。
fn fnv1a_hex(bytes: &[u8]) -> String {
    const BASIS: u64 = 14695981039346656037;
    const PRIME: u64 = 1099511628211;
    let mut hash = BASIS;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(PRIME);
    }
    format!("{hash:016x}")
}

fn legacy_rev(ctx: &AppCtx, doc_id: u64) -> Option<u32> {
    ctx.legacy().revs.get(&doc_id).copied()
}

fn missing_legacy_snapshot(doc_id: u64) -> String {
    quire_docs::missing_snapshot(doc_id)
}

/* ------------------------------ 旧命令实现（可单测） ------------------------------ */

/// 旧版打开：委托 `DocSnapshotStore::open`（超限文件会报 FILE_TOO_LARGE 而不是撑爆内存），
/// 返回旧版扁平 `OpenedDocument` 结构；PDF 仍像以前一样在打开时校验并返回页数 / 页尺寸。
pub fn legacy_open_document_impl(ctx: &AppCtx, path: String) -> Result<LegacyOpenedDocument, String> {
    let opened = ctx
        .snapshots
        .open(Path::new(&path))
        .map_err(legacy_error_string)?;
    let snap = ctx
        .snapshots
        .snapshot(opened.doc_id, opened.rev)
        .ok_or_else(|| missing_legacy_snapshot(opened.doc_id.0))?;

    let mut pages: Option<usize> = None;
    let mut page_sizes: Option<Vec<LegacyPageSize>> = None;
    if snap.kind == DocumentKind::Pdf {
        match ctx.pdf_handle_for_snapshot(&snap) {
            Ok(handle) => {
                pages = Some(handle.info.page_count as usize);
                page_sizes = Some(
                    handle
                        .info
                        .pages
                        .iter()
                        .map(|p| LegacyPageSize {
                            width: p.width_pt,
                            height: p.height_pt,
                        })
                        .collect(),
                );
            }
            Err(err) => {
                let _ = ctx.snapshots.release(opened.doc_id, opened.rev);
                if ctx.snapshots.refs(opened.doc_id, opened.rev).unwrap_or(0) == 0 {
                    ctx.render_pool.remove_document(opened.doc_id, opened.rev);
                }
                return Err(legacy_error_string(err));
            }
        }
    }

    ctx.legacy()
        .revs
        .insert(opened.doc_id.0, opened.rev.0);

    Ok(LegacyOpenedDocument {
        path,
        name: opened.name.clone(),
        kind: snap.kind,
        size: opened.size_bytes,
        pages,
        fingerprint: Some(fnv1a_hex(&opened.bytes)),
        doc_id: opened.doc_id.0,
        page_sizes,
    })
}

/// 旧版释放：没有 rev 参数，通过兼容映射找到快照 rev；返回是否确实释放了快照。
pub fn legacy_release_document_impl(ctx: &AppCtx, doc_id: u64) -> bool {
    let rev = ctx.legacy().revs.remove(&doc_id);
    ctx.legacy().pdfs.remove(&doc_id);
    let Some(rev) = rev else {
        return false;
    };
    let id = DocId(doc_id);
    let r = Rev(rev);
    let existed = ctx.snapshots.release(id, r).is_ok();
    if ctx.snapshots.refs(id, r).unwrap_or(0) == 0 {
        ctx.render_pool.remove_document(id, r);
    }
    existed
}

fn legacy_snapshot_bytes(ctx: &AppCtx, doc_id: u64) -> Result<Arc<Vec<u8>>, String> {
    let rev = legacy_rev(ctx, doc_id).ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    let snap = ctx
        .snapshots
        .snapshot(DocId(doc_id), Rev(rev))
        .ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    Ok(snap.bytes.clone())
}

/// 旧版 `read_bytes`：返回快照完整原始字节。
pub fn legacy_read_bytes_impl(ctx: &AppCtx, doc_id: u64) -> Result<Vec<u8>, String> {
    let bytes = legacy_snapshot_bytes(ctx, doc_id)?;
    Ok((*bytes).clone())
}

fn legacy_encoding_labels(core_label: &str) -> (String, &'static str) {
    match core_label {
        "UTF-8" => ("utf-8".into(), "UTF-8"),
        "UTF-16LE" => ("utf-16le".into(), "UTF-16 LE"),
        "UTF-16BE" => ("utf-16be".into(), "UTF-16 BE"),
        "GB18030" => ("gb18030".into(), "GBK / GB18030"),
        other => (other.to_ascii_lowercase(), "未知编码"),
    }
}

/// 旧版 `read_text`：自动识别走 `quire_core::decode_text`（encoding_rs，跨平台一致）；
/// 旧前端手动选择编码时保留 `encoding` 覆盖行为。返回结构 `TextPayload` 不变。
pub fn legacy_read_text_impl(
    ctx: &AppCtx,
    doc_id: u64,
    encoding: Option<String>,
) -> Result<TextPayload, String> {
    let bytes = legacy_snapshot_bytes(ctx, doc_id)?;
    if let Some(requested) = encoding.as_deref() {
        let decoded = quire_md::decode_text(&bytes, Some(requested));
        let encoding_label = decoded.encoding_label().to_string();
        return Ok(TextPayload {
            text: decoded.text,
            encoding: decoded.encoding,
            encoding_label,
            certain: decoded.certain,
        });
    }
    let decoded = quire_core::decode_text(&bytes);
    let (encoding, encoding_label) = legacy_encoding_labels(&decoded.encoding);
    Ok(TextPayload {
        text: decoded.text,
        encoding,
        encoding_label: encoding_label.to_string(),
        certain: !decoded.had_replacement_chars,
    })
}

/// 旧版 `render_pdf_page`：委托异步有界 `RenderPool`（PNG 字节，旧返回格式不变）。
pub async fn legacy_render_pdf_page_impl(
    ctx: AppCtx,
    doc_id: u64,
    page: usize,
    scale: f32,
) -> Result<Vec<u8>, String> {
    let rev = legacy_rev(&ctx, doc_id).ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    let snap = ctx
        .snapshots
        .snapshot(DocId(doc_id), Rev(rev))
        .ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    let handle = ctx
        .pdf_handle_for_snapshot(&snap)
        .map_err(legacy_error_string)?;
    let page_u32 = u32::try_from(page)
        .map_err(|_| legacy_error_string(AppError::invalid_argument("页码超出范围")))?;
    if page_u32 >= handle.info.page_count {
        return Err(legacy_error_string(AppError::invalid_argument(format!(
            "页码超出范围：第 {page} 页（共 {} 页）",
            handle.info.page_count
        ))));
    }
    // 旧实现用 clamp_scale：非有限值按 1.0，其余夹在 0.1..=8.0。
    let scale = if scale.is_finite() {
        scale.clamp(0.1, 8.0)
    } else {
        1.0
    };
    let tab_id = format!("legacy-{doc_id}");
    let id = DocId(doc_id);
    let generation = ctx.render_pool.current_generation(&tab_id, id);
    let request = RenderRequest {
        doc_id: id,
        rev: Rev(rev),
        page: page_u32,
        scale,
        rotation: Rotation::R0,
        clip_rect: None,
        format: BitmapFormat::Png,
        generation,
    };
    let bitmap = render_bitmap(&ctx, &snap, &tab_id, request, generation, None)
        .await
        .map_err(legacy_error_string)?;
    Ok(bitmap.bytes)
}

/// 旧版 `pdf_page_text`：仍使用旧 `PdfDoc::page_text`（返回旧 `PageText` 结构，含 `items` 与 `vertical`），
/// 保证旧前端的文字层 / 选中搜索行为不变。
pub fn legacy_pdf_page_text_impl(
    ctx: &AppCtx,
    doc_id: u64,
    page: usize,
) -> Result<quire_pdf::PageText, String> {
    let rev = legacy_rev(ctx, doc_id).ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    let snap = ctx
        .snapshots
        .snapshot(DocId(doc_id), Rev(rev))
        .ok_or_else(|| missing_legacy_snapshot(doc_id))?;
    if snap.kind != DocumentKind::Pdf {
        return Err("这份文档不是 PDF，无法提取文字".into());
    }
    let cached = { ctx.legacy().pdfs.get(&doc_id).cloned() };
    let pdf = match cached {
        Some(pdf) => pdf,
        None => {
            let opened = quire_pdf::PdfDoc::open(snap.bytes.clone())
                .map_err(|e| legacy_error_string(AppError::parse_failed(e.to_string())))?;
            let arc = Arc::new(opened);
            ctx.legacy().pdfs.insert(doc_id, arc.clone());
            arc
        }
    };
    pdf.page_text(page)
        .map_err(|e| legacy_error_string(AppError::invalid_argument(e.to_string())))
}

pub fn markdown_html_impl(text: String) -> MarkdownHtml {
    let doc = quire_md::render_document(&text);
    MarkdownHtml {
        html: doc.html,
        outline: doc.outline,
        blocked_images: doc.blocked_images,
        blocked_links: doc.blocked_links,
    }
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        exe: std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_default(),
        platform: std::env::consts::OS.into(),
    }
}

/// 双模打开：
/// - 传了 `tabId`（新前端）→ 走 v2，返回 `{ docId, rev, kind, sizeBytes, meta, engine?, rawUrl }`；
/// - 没传 `tabId`（旧前端）→ 旧返回结构与旧字符串错误。
#[tauri::command]
pub async fn open_document(
    state: State<'_, AppState>,
    path: String,
    tab_id: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let ctx = state.ctx();
    match tab_id {
        Some(tab_id) => match commands_v2::open_document_impl(ctx, path, tab_id).await {
            Ok(doc) => serde_json::to_value(&doc).map_err(|e| {
                CommandError::App(AppError::parse_failed(format!("序列化失败：{e}")))
            }),
            Err(err) => Err(CommandError::App(err)),
        },
        None => {
            deprecation_log("open_document(path)");
            match tokio::task::spawn_blocking(move || legacy_open_document_impl(&ctx, path)).await
            {
                Ok(Ok(doc)) => serde_json::to_value(&doc)
                    .map_err(|e| CommandError::Legacy(format!("序列化失败：{e}"))),
                Ok(Err(message)) => Err(CommandError::Legacy(message)),
                Err(e) => Err(CommandError::Legacy(format!("后台任务异常：{e}"))),
            }
        }
    }
}

/// 双模释放：
/// - 传了 `rev`（新前端）→ v2，返回 `null`；
/// - 没传 `rev`（旧前端）→ 返回旧版布尔值。
#[tauri::command]
pub async fn release_document(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: Option<u32>,
    tab_id: Option<String>,
) -> Result<serde_json::Value, AppError> {
    let ctx = state.ctx();
    match rev {
        Some(rev) => {
            commands_v2::release_document_impl(ctx, doc_id, rev, tab_id.unwrap_or_default()).await?;
            Ok(serde_json::Value::Null)
        }
        None => {
            deprecation_log("release_document(docId)");
            let ctx2 = ctx.clone();
            let existed = tokio::task::spawn_blocking(move || legacy_release_document_impl(&ctx2, doc_id))
                .await
                .unwrap_or(false);
            Ok(serde_json::Value::Bool(existed))
        }
    }
}

/// 读取快照的完整原始字节（返回 `ArrayBuffer` 给前端）。旧命令，返回格式不变。
#[tauri::command]
pub async fn read_bytes(state: State<'_, AppState>, doc_id: u64) -> Result<Response, String> {
    deprecation_log("read_bytes");
    let ctx = state.ctx();
    match tokio::task::spawn_blocking(move || legacy_read_bytes_impl(&ctx, doc_id)).await {
        Ok(Ok(bytes)) => Ok(Response::new(bytes)),
        Ok(Err(message)) => Err(message),
        Err(e) => Err(format!("后台任务异常：{e}")),
    }
}

/// 按编码解码快照文本（旧命令，返回 `TextPayload` 不变）。
#[tauri::command]
pub async fn read_text(
    state: State<'_, AppState>,
    doc_id: u64,
    encoding: Option<String>,
) -> Result<TextPayload, String> {
    deprecation_log("read_text");
    let ctx = state.ctx();
    match tokio::task::spawn_blocking(move || legacy_read_text_impl(&ctx, doc_id, encoding)).await {
        Ok(result) => result,
        Err(e) => Err(format!("后台任务异常：{e}")),
    }
}

#[tauri::command]
pub async fn markdown_html(text: String) -> MarkdownHtml {
    deprecation_log("markdown_html");
    match tokio::task::spawn_blocking(move || markdown_html_impl(text)).await {
        Ok(html) => html,
        Err(_) => MarkdownHtml {
            html: String::new(),
            outline: Vec::new(),
            blocked_images: 0,
            blocked_links: 0,
        },
    }
}

/// 把快照里 PDF 的第 `page` 页（0 起）渲染成 PNG 字节（旧命令，返回 PNG 不变）。
#[tauri::command]
pub async fn render_pdf_page(
    state: State<'_, AppState>,
    doc_id: u64,
    page: usize,
    scale: f32,
) -> Result<Response, String> {
    deprecation_log("render_pdf_page");
    let ctx = state.ctx();
    match legacy_render_pdf_page_impl(ctx, doc_id, page, scale).await {
        Ok(png) => Ok(Response::new(png)),
        Err(message) => Err(message),
    }
}

/// 提取快照里 PDF 第 `page` 页（0 起）的文字与位置（旧命令，返回 `PageText` 不变）。
#[tauri::command]
pub async fn pdf_page_text(
    state: State<'_, AppState>,
    doc_id: u64,
    page: usize,
) -> Result<quire_pdf::PageText, String> {
    deprecation_log("pdf_page_text");
    let ctx = state.ctx();
    match tokio::task::spawn_blocking(move || legacy_pdf_page_text_impl(&ctx, doc_id, page)).await {
        Ok(result) => result,
        Err(e) => Err(format!("后台任务异常：{e}")),
    }
}

#[tauri::command]
pub fn defaults_status(exts: Vec<String>) -> Vec<ExtensionStatus> {
    associations::status(&exts)
}

#[tauri::command]
pub fn register_associations(exts: Vec<String>) -> Result<(), String> {
    associations::register(&exts)
}

#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), String> {
    associations::open_default_apps_settings()
}

/// 打开用户明确确认过的外部链接（只允许 http / https / mailto）。
/// Windows 走 `ShellExecuteW`，不经过 cmd 解析，链接里的 `&` 等字符不会被当成命令分隔符。
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    let allowed = lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:");
    if !allowed {
        return Err("只允许打开 http / https / mailto 链接".into());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("链接包含非法字符".into());
    }
    associations::open_uri(trimmed)
}

/// 取走（并清空）启动时 / 二次启动时带进来的待打开文件。
#[tauri::command]
pub fn take_pending_files(state: State<'_, crate::PendingFiles>) -> Vec<String> {
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}