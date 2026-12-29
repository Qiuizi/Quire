//! v0.4.0 B2：HTML 安全预览准备（`html_preview_prepare`）。

use std::sync::Arc;

use quire_core::{AppError, DocumentKind};
use quire_office_meta::html_preview::{html_preview_url, sanitize_html_document};
use quire_office_meta::OfficeLimits;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

/// HTML 预览响应上限（64 MB）。
pub const HTML_PREVIEW_MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlPreview {
    pub url: String,
    pub blocked_external: Vec<String>,
    pub stripped_scripts: usize,
    pub encoding: String,
    pub title: Option<String>,
}

async fn blocking<T, F>(f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(result) => result,
        Err(e) => Err(AppError::parse_failed(format!("后台任务异常：{e}"))),
    }
}

pub fn html_preview_cache_path(app_data_dir: &std::path::Path, doc_id: u64, rev: u32) -> std::path::PathBuf {
    app_data_dir
        .join("cache")
        .join("html-preview")
        .join(format!("{doc_id}-{rev}.html"))
}

pub async fn html_preview_prepare_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<HtmlPreview, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        if snap.kind != DocumentKind::Html {
            return Err(AppError::unsupported_format("这份文档不是 HTML，无法生成网页预览"));
        }
        let size = snap.bytes.len() as u64;
        if size > HTML_PREVIEW_MAX_BYTES {
            return Err(AppError::file_too_large(size, HTML_PREVIEW_MAX_BYTES));
        }
        let decoded = quire_core::decode_text(&snap.bytes);
        if decoded.had_replacement_chars && decoded.text.trim().is_empty() {
            return Err(AppError::encoding_reason(
                "HTML 文件无法按 UTF-8 或 GB18030 解码",
                "decodeFailed",
            ));
        }
        let limits = OfficeLimits::default();
        let sanitized = sanitize_html_document(&decoded.text, &limits, doc_id, rev)?;
        // 结果缓存在 app_data_dir/cache/html-preview/，不写源文件目录。
        let cache_path = html_preview_cache_path(&m2.app_data_dir, doc_id, rev);
        if let Some(parent) = cache_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::io(format!("无法创建 HTML 预览缓存目录：{e}")))?;
        }
        std::fs::write(&cache_path, sanitized.html.as_bytes())
            .map_err(|e| AppError::io(format!("无法写入 HTML 预览缓存：{e}")))?;
        Ok(HtmlPreview {
            url: html_preview_url(doc_id, rev),
            blocked_external: sanitized.blocked_external,
            stripped_scripts: sanitized.stripped_scripts,
            encoding: decoded.encoding,
            title: sanitized.title,
        })
    })
    .await
}

#[tauri::command]
pub async fn html_preview_prepare(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<HtmlPreview, AppError> {
    html_preview_prepare_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}