//! M3-T4 EPUB 命令：`epub_open` / `epub_read_chapter`。

use std::sync::Arc;

use quire_core::AppError;
use quire_office_meta::epub::{
    build_open_result, parse_epub, read_chapter_text, EpubChapterText, EpubOpenResult,
};
use quire_office_meta::OfficeLimits;
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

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

pub async fn epub_open_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<EpubOpenResult, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2, doc_id, rev).await?;
    if identity.kind != "epub" {
        return Err(AppError::invalid_argument(format!(
            "当前文档不是 EPUB（kind = {}）",
            identity.kind
        )));
    }
    let fallback_title = quire_store::identity::title_from_path(&identity.canonical_path);
    let doc_key = identity.doc_key;
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let limits = OfficeLimits::default();
        let book = parse_epub(&snap.bytes, &limits)?;
        Ok(build_open_result(
            &book,
            &doc_key,
            doc_id,
            rev,
            &fallback_title,
        ))
    })
    .await
}

pub async fn epub_read_chapter_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    spine_index: u32,
) -> Result<EpubChapterText, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let limits = OfficeLimits::default();
        let book = parse_epub(&snap.bytes, &limits)?;
        read_chapter_text(&snap.bytes, &book, spine_index, &limits)
    })
    .await
}

#[tauri::command]
pub async fn epub_open(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<EpubOpenResult, AppError> {
    epub_open_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}

#[tauri::command]
pub async fn epub_read_chapter(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    spine_index: u32,
) -> Result<EpubChapterText, AppError> {
    epub_read_chapter_impl(state.ctx(), doc_id, rev, spine_index).await
}