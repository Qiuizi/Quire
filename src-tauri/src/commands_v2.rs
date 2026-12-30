//! M1 v2 异步命令：统一返回 `Result<T, AppError>`，错误体为 `{ code, message, retryable, details? }`。
//!
//! 每个命令拆成两层：
//! - `*_impl(ctx: AppCtx, ...)`：不依赖 Tauri 运行时，可在单元测试里直接调用；
//! - `#[tauri::command]` 薄包装：只把 `State<'_, AppState>` 换成 `AppCtx`。
//!
//! `open_document` / `release_document` 与旧版命令同名，由 `commands.rs` 里的双模兼容层
//! 统一注册（带 `tabId` / `rev` 走本模块的 v2 实现，否则走旧返回格式）。

use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::sync::Arc;

use quire_core::{AppError, DocId, DocumentKind, Rev};
use quire_docs::pool::Snapshot;
use quire_pdf::engine::{EngineId, Outline, PageTextLayer, PdfDocumentInfo, RenderRequest};
use quire_pdf::{Priority, RenderJobContext};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::{AppCtx, AppState};

/// v2 的文档类型枚举（与前端 `DocumentKind` 对应；`html` / `epub` 在 M1 归入 `unknown`）。
pub fn kind_v2(kind: DocumentKind) -> &'static str {
    match kind {
        DocumentKind::Pdf => "pdf",
        DocumentKind::Markdown => "markdown",
        DocumentKind::Text => "text",
        DocumentKind::Docx => "docx",
        DocumentKind::Pptx => "pptx",
        DocumentKind::Xlsx => "xlsx",
        DocumentKind::Csv => "csv",
        DocumentKind::Code => "code",
        DocumentKind::Epub => "epub",
        DocumentKind::Html => "html",
        DocumentKind::Image => "image",
        DocumentKind::Unknown => "unknown",
    }
}

/// 文档元信息（序列化为外部标签枚举：`{ "pdf": PdfDocumentInfo }` /
/// `{ "text": { "encoding": ..., "lineCount": ... } }` / `{ "basic": { "name", "sizeBytes" } }`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DocumentMeta {
    Pdf(PdfDocumentInfo),
    Text { encoding: String, line_count: u64 },
    Basic { name: String, size_bytes: u64 },
}

/// v2 `open_document` 返回值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    pub doc_id: u64,
    pub rev: u32,
    pub kind: String,
    pub size_bytes: u64,
    pub meta: DocumentMeta,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine: Option<EngineId>,
    pub raw_url: String,
}

/// 内存统计（快照池 + 渲染池合并）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStats {
    pub snapshot_bytes: u64,
    pub snapshot_pinned_bytes: u64,
    pub bitmap_cache_bytes: u64,
    pub inflight_render_bytes: u64,
    pub queued_jobs: u64,
    pub render_threads: u32,
    pub hayro_session_rebuilds: u64,
}

/// `quire-asset` 原始字节的完整 URL。
///
/// Windows 上 Tauri 把自定义协议映射为 `http://<scheme>.localhost/...`，其他平台为
/// `<scheme>://localhost/...`；与前端 `convertFileSrc` 生成的实际访问形式一致。
pub fn raw_doc_url(doc_id: u64, rev: u32) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/doc/{doc_id}/{rev}/raw")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/doc/{doc_id}/{rev}/raw")
    }
}

fn count_lines(text: &str) -> u64 {
    text.lines().count() as u64
}

/// 把可能阻塞的 IO / 解析 / 解码放到阻塞线程池。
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

fn compute_meta(ctx: &AppCtx, snap: &Arc<Snapshot>) -> Result<DocumentMeta, AppError> {
    match snap.kind {
        DocumentKind::Pdf => {
            let handle = ctx.pdf_handle_for_snapshot(snap)?;
            Ok(DocumentMeta::Pdf(handle.info.clone()))
        }
        DocumentKind::Markdown | DocumentKind::Text => {
            let decoded = quire_core::decode_text(&snap.bytes);
            Ok(DocumentMeta::Text {
                encoding: decoded.encoding,
                line_count: count_lines(&decoded.text),
            })
        }
        _ => Ok(DocumentMeta::Basic {
            name: snap.name.clone(),
            size_bytes: snap.size_bytes(),
        }),
    }
}

/// v2 打开：等价于 `DocSnapshotStore::open` + 元信息；PDF 打开失败会回滚本次引用。
pub async fn open_document_impl(
    ctx: AppCtx,
    path: String,
    tab_id: String,
) -> Result<OpenedDocument, AppError> {
    let _ = tab_id;
    blocking(move || {
        let opened = ctx.snapshots.open(Path::new(&path))?;
        let snap = match ctx.snapshots.snapshot(opened.doc_id, opened.rev) {
            Some(s) => s,
            None => {
                let _ = ctx.snapshots.release(opened.doc_id, opened.rev);
                return Err(AppError::snapshot_gone(opened.doc_id.0, opened.rev.0));
            }
        };
        let meta = match compute_meta(&ctx, &snap) {
            Ok(meta) => meta,
            Err(err) => {
                // 回滚本次打开：释放引用；若已无人持有则同时清掉该快照的位图缓存。
                let _ = ctx.snapshots.release(opened.doc_id, opened.rev);
                if ctx.snapshots.refs(opened.doc_id, opened.rev).unwrap_or(0) == 0 {
                    ctx.render_pool.remove_document(opened.doc_id, opened.rev);
                }
                return Err(err);
            }
        };
        let is_pdf = snap.kind == DocumentKind::Pdf;
        Ok(OpenedDocument {
            doc_id: opened.doc_id.0,
            rev: opened.rev.0,
            kind: kind_v2(snap.kind).to_string(),
            size_bytes: opened.size_bytes,
            meta,
            engine: if is_pdf {
                Some(ctx.pdf_engine.id())
            } else {
                None
            },
            raw_url: raw_doc_url(opened.doc_id.0, opened.rev.0),
        })
    })
    .await
}

/// v2 释放：`refs -= 1`；引用归零时清掉该 `(docId, rev)` 的位图缓存并使旧渲染会话失效。
pub async fn release_document_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    tab_id: String,
) -> Result<(), AppError> {
    let _ = tab_id;
    let id = DocId(doc_id);
    let r = Rev(rev);
    // 已释放（refs 已为 0）或不存在都按 SNAPSHOT_GONE 处理，避免重复释放把引用减成负数。
    let snap = ctx
        .snapshots
        .snapshot(id, r)
        .ok_or_else(|| AppError::snapshot_gone(doc_id, rev))?;
    if snap.ref_count() == 0 {
        return Err(AppError::snapshot_gone(doc_id, rev));
    }
    ctx.snapshots.release(id, r)?;
    let remaining = ctx.snapshots.refs(id, r).unwrap_or(0);
    if remaining == 0 {
        ctx.render_pool.remove_document(id, r);
    }
    Ok(())
}

pub async fn get_document_meta_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentMeta, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        compute_meta(&ctx, &snap)
    })
    .await
}

pub async fn get_pdf_outline_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
) -> Result<Outline, AppError> {
    blocking(move || {
        let handle = ctx.pdf_handle(doc_id, rev)?;
        match std::panic::catch_unwind(AssertUnwindSafe(|| handle.doc.outline())) {
            Ok(result) => result,
            Err(_) => Err(AppError::parse_panic()),
        }
    })
    .await
}

pub async fn get_pdf_page_text_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    page: u32,
) -> Result<PageTextLayer, AppError> {
    blocking(move || {
        let handle = ctx.pdf_handle(doc_id, rev)?;
        if page >= handle.info.page_count {
            return Err(AppError::invalid_argument(format!(
                "页码超出范围：{page}（共 {} 页）",
                handle.info.page_count
            )));
        }
        match std::panic::catch_unwind(AssertUnwindSafe(|| handle.doc.page_text(page))) {
            Ok(result) => result,
            Err(_) => Err(AppError::parse_panic()),
        }
    })
    .await
}

/// 取消该标签（以及 `quire-asset` 资源视口）上早于 `generation` 的渲染请求。
///
/// 协议 URL 不带 `tabId`，因此位图请求统一挂在固定资源视口 `ASSET_TAB_ID` 上；
/// 这里两处一起提升，保证 `cancel_render_generation` 后旧 `gen` 的协议请求返回 409。
pub async fn cancel_render_generation_impl(
    ctx: AppCtx,
    tab_id: String,
    doc_id: u64,
    generation: u64,
) -> Result<(), AppError> {
    let id = DocId(doc_id);
    ctx.render_pool.cancel_generation(&tab_id, id, generation);
    ctx.render_pool
        .cancel_generation(crate::protocol::ASSET_TAB_ID, id, generation);
    Ok(())
}

pub async fn decode_text_document_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
) -> Result<quire_core::DecodedText, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        Ok(quire_core::decode_text(&snap.bytes))
    })
    .await
}

pub async fn get_memory_stats_impl(ctx: AppCtx) -> Result<MemoryStats, AppError> {
    let snapshots = ctx.snapshots.stats();
    let pool = ctx.render_pool.stats();
    Ok(MemoryStats {
        snapshot_bytes: snapshots.snapshot_bytes,
        snapshot_pinned_bytes: snapshots.snapshot_pinned_bytes,
        bitmap_cache_bytes: pool.bitmap_cache_bytes,
        inflight_render_bytes: pool.inflight_render_bytes,
        queued_jobs: pool.queued_jobs,
        render_threads: pool.render_threads,
        hayro_session_rebuilds: pool.hayro_session_rebuilds,
    })
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn get_document_meta(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentMeta, AppError> {
    get_document_meta_impl(state.ctx(), doc_id, rev).await
}

#[tauri::command]
pub async fn get_pdf_outline(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<Outline, AppError> {
    get_pdf_outline_impl(state.ctx(), doc_id, rev).await
}

#[tauri::command]
pub async fn get_pdf_page_text(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    page: u32,
) -> Result<PageTextLayer, AppError> {
    get_pdf_page_text_impl(state.ctx(), doc_id, rev, page).await
}

#[tauri::command]
pub async fn cancel_render_generation(
    state: State<'_, AppState>,
    tab_id: String,
    doc_id: u64,
    generation: u64,
) -> Result<(), AppError> {
    cancel_render_generation_impl(state.ctx(), tab_id, doc_id, generation).await
}

#[tauri::command]
pub async fn decode_text_document(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<quire_core::DecodedText, AppError> {
    decode_text_document_impl(state.ctx(), doc_id, rev).await
}

#[tauri::command]
pub async fn get_memory_stats(state: State<'_, AppState>) -> Result<MemoryStats, AppError> {
    get_memory_stats_impl(state.ctx()).await
}

/// 供协议层与旧兼容层复用：按快照构造渲染请求并走异步有界渲染池。
pub async fn render_bitmap(
    ctx: &AppCtx,
    snap: &Arc<Snapshot>,
    tab_id: &str,
    request: RenderRequest,
    generation: u64,
    tile_key: Option<(u16, u16, u16)>,
) -> Result<quire_pdf::engine::RenderedBitmap, AppError> {
    let handle = ctx.pdf_handle_for_snapshot(snap)?;
    let job = RenderJobContext {
        tab_id: tab_id.to_string(),
        generation,
        bytes: snap.bytes.clone(),
        pages: handle.pages.clone(),
        tile_key,
    };
    ctx.render_pool.render(job, request, Priority::Visible).await
}