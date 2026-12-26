//! 前端能调用的 Tauri 命令：文件读取、渲染、Windows 关联与引导状态。

use std::path::PathBuf;
use std::sync::Arc;

use tauri::State;
use tauri::ipc::Response;

use quire_core::{DocumentInfo, DocumentKind, ExtensionStatus, OutlineNode};

use crate::associations;
use crate::{PendingFiles, PdfCache};

/// 取出最近一份 PDF 的字节；路径变了才重新读盘。
fn cached_pdf_bytes(state: &PdfCache, path: &str) -> Result<Arc<Vec<u8>>, String> {
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((cached_path, bytes)) = guard.as_ref() {
        if cached_path == path {
            return Ok(bytes.clone());
        }
    }
    let bytes = Arc::new(std::fs::read(path).map_err(|e| format!("读取失败：{e}"))?);
    *guard = Some((path.to_string(), bytes.clone()));
    Ok(bytes)
}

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

#[tauri::command]
pub fn open_document(path: String, state: State<'_, PdfCache>) -> Result<DocumentInfo, String> {
    let p = PathBuf::from(&path);
    let meta = std::fs::metadata(&p).map_err(|e| format!("读取失败：{e}"))?;
    if !meta.is_file() {
        return Err("这不是一个文件".into());
    }
    let kind = DocumentKind::from_path(&p);
    let pages = if kind == DocumentKind::Pdf {
        let bytes = cached_pdf_bytes(&state, &path)?;
        Some(quire_pdf::page_count(bytes.as_slice()).map_err(|e| e.to_string())?)
    } else {
        None
    };
    Ok(DocumentInfo {
        path: p.display().to_string(),
        name: p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        kind,
        size: meta.len(),
        pages,
    })
}

/// 读取整个文件的原始字节（返回 `ArrayBuffer` 给前端）。
#[tauri::command]
pub fn read_bytes(path: String) -> Result<Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("读取失败：{e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn read_text(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("读取失败：{e}"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub fn markdown_html(text: String) -> MarkdownHtml {
    MarkdownHtml {
        html: quire_md::render(&text),
        outline: quire_md::outline(&text),
    }
}

/// 把 PDF 的第 `page` 页（0 起）渲染成 PNG 字节。
#[tauri::command]
pub fn render_pdf_page(
    state: State<'_, PdfCache>,
    path: String,
    page: usize,
    scale: f32,
) -> Result<Response, String> {
    let bytes = cached_pdf_bytes(&state, &path)?;
    let png = quire_pdf::render_page_png(bytes.as_slice(), page, scale).map_err(|e| e.to_string())?;
    Ok(Response::new(png))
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

/// 取走（并清空）启动时 / 二次启动时带进来的待打开文件。
#[tauri::command]
pub fn take_pending_files(state: State<'_, PendingFiles>) -> Vec<String> {
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}