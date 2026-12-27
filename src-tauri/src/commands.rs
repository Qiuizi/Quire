//! 前端能调用的 Tauri 命令：文件读取、渲染、Windows 关联与引导状态。
//!
//! Q03 起，所有读取 / 渲染都按**文档快照 id**（`docId`）取数据，不再按路径缓存：
//! 一次显式打开 = 一份不可变快照，大小、页数、位图、文本都来自同一份字节。

use tauri::State;
use tauri::ipc::Response;

use quire_core::{ExtensionStatus, OutlineNode};
use quire_docs::{DocumentStore, OpenError, OpenedDocument, Snapshot, missing_snapshot};

use crate::associations;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub exe: String,
    pub platform: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownHtml {
    pub html: String,
    pub outline: Vec<OutlineNode>,
    pub blocked_images: usize,
    pub blocked_links: usize,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPayload {
    pub text: String,
    pub encoding: String,
    pub encoding_label: String,
    pub certain: bool,
}

fn snapshot(store: &DocumentStore, doc_id: u64) -> Result<std::sync::Arc<Snapshot>, String> {
    store.get(doc_id).ok_or_else(|| missing_snapshot(doc_id))
}

fn open_error_message(err: OpenError) -> String {
    err.to_string()
}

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

/// 显式打开一份文件：每次都重新读盘并建立新快照（见 `quire_docs::DocumentStore`）。
#[tauri::command]
pub fn open_document(
    path: String,
    store: State<'_, DocumentStore>,
) -> Result<OpenedDocument, String> {
    store
        .open_path(&path)
        .map(|snap| snap.opened())
        .map_err(open_error_message)
}

/// 关闭标签页时释放快照，回收内存。
#[tauri::command]
pub fn release_document(doc_id: u64, store: State<'_, DocumentStore>) -> bool {
    store.release(doc_id)
}

/// 读取快照的完整原始字节（返回 `ArrayBuffer` 给前端）。
#[tauri::command]
pub fn read_bytes(doc_id: u64, store: State<'_, DocumentStore>) -> Result<Response, String> {
    let snap = snapshot(&store, doc_id)?;
    Ok(Response::new(snap.bytes.as_ref().clone()))
}

/// 按编码解码快照文本。`encoding` 为 `None` 时自动识别（UTF-8 / UTF-16 BOM / GBK）。
#[tauri::command]
pub fn read_text(
    doc_id: u64,
    encoding: Option<String>,
    store: State<'_, DocumentStore>,
) -> Result<TextPayload, String> {
    let snap = snapshot(&store, doc_id)?;
    let decoded = quire_md::decode_text(&snap.bytes, encoding.as_deref());
    let encoding_label = decoded.encoding_label().to_string();
    Ok(TextPayload {
        text: decoded.text,
        encoding: decoded.encoding,
        encoding_label,
        certain: decoded.certain,
    })
}

#[tauri::command]
pub fn markdown_html(text: String) -> MarkdownHtml {
    let doc = quire_md::render_document(&text);
    MarkdownHtml {
        html: doc.html,
        outline: doc.outline,
        blocked_images: doc.blocked_images,
        blocked_links: doc.blocked_links,
    }
}

/// 把快照里 PDF 的第 `page` 页（0 起）渲染成 PNG 字节。
#[tauri::command]
pub fn render_pdf_page(
    doc_id: u64,
    page: usize,
    scale: f32,
    store: State<'_, DocumentStore>,
) -> Result<Response, String> {
    let snap = snapshot(&store, doc_id)?;
    let pdf = snap
        .pdf
        .as_ref()
        .ok_or_else(|| "这份文档不是 PDF，无法渲染页面".to_string())?;
    let png = pdf.render_page_png(page, scale).map_err(|e| e.to_string())?;
    Ok(Response::new(png))
}

/// 提取快照里 PDF 第 `page` 页（0 起）的文字与位置；扫描页返回空 `items`。
#[tauri::command]
pub fn pdf_page_text(
    doc_id: u64,
    page: usize,
    store: State<'_, DocumentStore>,
) -> Result<quire_pdf::PageText, String> {
    let snap = snapshot(&store, doc_id)?;
    let pdf = snap
        .pdf
        .as_ref()
        .ok_or_else(|| "这份文档不是 PDF，无法提取文字".to_string())?;
    pdf.page_text(page).map_err(|e| e.to_string())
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