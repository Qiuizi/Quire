//! M3-T3 命令：DOCX 局部节点编辑（打开会话 / 分段读块 / 批量补丁 / 另存为 / 覆盖 / 关闭 / 草稿）。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_core::AppError;
use quire_office_meta::docx_edit::{
    DocxBlock, DocxBookmark, DocxDraft, DocxEditStore, DocxPatch, DocxPatchResult, DocxSaveResult,
    DocxSectionSetup, DocxSessionInfo,
};
use quire_office_meta::OfficeLimits;
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::commands_m3_library::EditLeaseState;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Clone, Default)]
pub struct DocxEditState(pub Arc<DocxEditStore>);

impl DocxEditState {
    pub fn store(&self) -> Arc<DocxEditStore> {
        self.0.clone()
    }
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

fn is_docm(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("docm"))
        .unwrap_or(false)
}

pub async fn docx_edit_open_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    doc_id: u64,
    rev: u32,
) -> Result<DocxSessionInfo, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2, doc_id, rev).await?;
    if identity.kind != "docx" {
        return Err(AppError::unsupported_format(format!(
            "DOCX 编辑器不支持文档类型：{}",
            identity.kind
        )));
    }
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let path = &snap.key.canonical_path;
        let docm = is_docm(path);
        store.open(
            &identity.doc_key,
            path,
            &snap.bytes,
            docm,
            &OfficeLimits::default(),
        )
    })
    .await
}

pub async fn docx_read_blocks_impl(
    store: Arc<DocxEditStore>,
    session_id: String,
    start: u32,
    count: u32,
) -> Result<(u32, Vec<DocxBlock>), AppError> {
    blocking(move || {
        let page = store.read_blocks(&session_id, start, count)?;
        Ok((page.start, page.blocks))
    })
    .await
}

pub async fn docx_get_page_setup_impl(
    store: Arc<DocxEditStore>,
    session_id: String,
) -> Result<Vec<DocxSectionSetup>, AppError> {
    blocking(move || store.page_setup(&session_id)).await
}
pub async fn docx_list_bookmarks_impl(
    store: Arc<DocxEditStore>,
    session_id: String,
) -> Result<Vec<DocxBookmark>, AppError> {
    blocking(move || store.list_bookmarks(&session_id)).await
}
pub async fn docx_apply_patches_impl(
    store: Arc<DocxEditStore>,
    session_id: String,
    patches: Vec<DocxPatch>,
) -> Result<DocxPatchResult, AppError> {
    blocking(move || store.apply_patches(&session_id, &patches, &OfficeLimits::default())).await
}

pub async fn docx_save_as_impl(
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<DocxSaveResult, AppError> {
    blocking(move || {
        store.save_as(
            &session_id,
            &PathBuf::from(&target_path),
            overwrite_existing.unwrap_or(false),
            &m2.app_data_dir,
            &OfficeLimits::default(),
        )
    })
    .await
}

pub async fn docx_overwrite_impl(
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    session_id: String,
    expected_fingerprint: String,
    acknowledge_warnings: Option<bool>,
) -> Result<DocxSaveResult, AppError> {
    let store_for_block = store.clone();
    let session_for_block = session_id.clone();
    let res = blocking(move || {
        store_for_block.overwrite(
            &session_for_block,
            &expected_fingerprint,
            acknowledge_warnings.unwrap_or(false),
            &m2.app_data_dir,
            &OfficeLimits::default(),
        )
    })
    .await?;
    if let Some((path, doc_key)) = store.session_source(&session_id) {
        quire_store::edit_text::record_self_write(&path, &doc_key, &res.fingerprint);
    }
    Ok(res)
}

pub async fn docx_edit_close_impl(
    store: Arc<DocxEditStore>,
    session_id: String,
) -> Result<(), AppError> {
    blocking(move || store.close(&session_id)).await
}

pub async fn docx_draft_put_impl(
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    session_id: String,
) -> Result<(String,), AppError> {
    blocking(move || Ok((store.draft_put(&session_id, &m2.app_data_dir)?.updated_at,))).await
}

pub async fn docx_draft_get_impl(
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    doc_key: String,
) -> Result<Option<DocxDraft>, AppError> {
    blocking(move || store.draft_get(&doc_key, &m2.app_data_dir)).await
}

pub async fn docx_draft_delete_impl(
    m2: Arc<M2Backend>,
    store: Arc<DocxEditStore>,
    doc_key: String,
) -> Result<(), AppError> {
    blocking(move || store.draft_delete(&doc_key, &m2.app_data_dir)).await
}

#[tauri::command]
pub async fn docx_edit_open(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    doc_id: u64,
    rev: u32,
) -> Result<DocxSessionInfo, AppError> {
    docx_edit_open_impl(state.ctx(), m2.backend()?, docx.store(), doc_id, rev).await
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxReadBlocksResponse {
    pub start: u32,
    pub blocks: Vec<DocxBlock>,
}

#[tauri::command]
pub async fn docx_read_blocks(
    docx: State<'_, DocxEditState>,
    session_id: String,
    start: u32,
    count: u32,
) -> Result<DocxReadBlocksResponse, AppError> {
    let (start, blocks) = docx_read_blocks_impl(docx.store(), session_id, start, count).await?;
    Ok(DocxReadBlocksResponse { start, blocks })
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPageSetupResponse {
    pub sections: Vec<DocxSectionSetup>,
}

#[tauri::command]
pub async fn docx_get_page_setup(
    docx: State<'_, DocxEditState>,
    session_id: String,
) -> Result<DocxPageSetupResponse, AppError> {
    let sections = docx_get_page_setup_impl(docx.store(), session_id).await?;
    Ok(DocxPageSetupResponse { sections })
}
#[tauri::command]
pub async fn docx_list_bookmarks(
    docx: State<'_, DocxEditState>,
    session_id: String,
) -> Result<Vec<DocxBookmark>, AppError> {
    docx_list_bookmarks_impl(docx.store(), session_id).await
}
#[tauri::command]
pub async fn docx_apply_patches(
    docx: State<'_, DocxEditState>,
    session_id: String,
    patches: Vec<DocxPatch>,
) -> Result<DocxPatchResult, AppError> {
    docx_apply_patches_impl(docx.store(), session_id, patches).await
}

#[tauri::command]
pub async fn docx_save_as(
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<DocxSaveResult, AppError> {
    docx_save_as_impl(m2.backend()?, docx.store(), session_id, target_path, overwrite_existing).await
}

#[tauri::command]
pub async fn docx_overwrite(
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    leases: State<'_, EditLeaseState>,
    session_id: String,
    expected_fingerprint: String,
    acknowledge_warnings: Option<bool>,
    lease_id: Option<String>,
) -> Result<DocxSaveResult, AppError> {
    if let Some((_, doc_key)) = docx.store().session_source(&session_id) {
        leases.manager().check_active(&doc_key, lease_id.as_deref())?;
    }
    docx_overwrite_impl(
        m2.backend()?,
        docx.store(),
        session_id,
        expected_fingerprint,
        acknowledge_warnings,
    )
    .await
}

#[tauri::command]
pub async fn docx_edit_close(
    docx: State<'_, DocxEditState>,
    session_id: String,
) -> Result<(), AppError> {
    docx_edit_close_impl(docx.store(), session_id).await
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDraftPutResponse {
    pub updated_at: String,
}

#[tauri::command]
pub async fn docx_draft_put(
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    session_id: String,
) -> Result<DocxDraftPutResponse, AppError> {
    let (updated_at,) = docx_draft_put_impl(m2.backend()?, docx.store(), session_id).await?;
    Ok(DocxDraftPutResponse { updated_at })
}

#[tauri::command]
pub async fn docx_draft_get(
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    doc_key: String,
) -> Result<Option<DocxDraft>, AppError> {
    docx_draft_get_impl(m2.backend()?, docx.store(), doc_key).await
}

#[tauri::command]
pub async fn docx_draft_delete(
    m2: State<'_, M2State>,
    docx: State<'_, DocxEditState>,
    doc_key: String,
) -> Result<(), AppError> {
    docx_draft_delete_impl(m2.backend()?, docx.store(), doc_key).await
}