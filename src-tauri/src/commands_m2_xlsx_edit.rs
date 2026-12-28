//! M2-T6 命令：XLSX 轻量单元格编辑（打开会话 / 窗口与单元格读取 / 批量补丁 / 另存为 / 覆盖 / 关闭）。

use std::path::PathBuf;
use std::sync::Arc;

use quire_core::AppError;
use quire_office_meta::xlsx_edit::save::{overwrite, save_as};
use quire_office_meta::xlsx_edit::{
    apply_patches, build_window, cell_get, XlsxCell, XlsxEditSession, XlsxEditStore,
    XlsxPatch, XlsxPatchResult, XlsxSaveResult, XlsxWindow,
};
use quire_office_meta::OfficeLimits;
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::commands_m3_library::EditLeaseState;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

/// Tauri 管理的 XLSX 编辑会话仓库（Arc 以便移交给 spawn_blocking）。
#[derive(Clone, Default)]
pub struct XlsxEditState(pub Arc<XlsxEditStore>);

impl XlsxEditState {
    pub fn store(&self) -> Arc<XlsxEditStore> {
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

pub async fn xlsx_edit_open_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    store: Arc<XlsxEditStore>,
    doc_id: u64,
    rev: u32,
) -> Result<XlsxEditSession, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2, doc_id, rev).await?;
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        store.open(
            &identity.doc_key,
            &snap.key.canonical_path,
            &snap.bytes,
            &OfficeLimits::default(),
        )
    })
    .await
}

pub async fn xlsx_read_window_impl(
    store: Arc<XlsxEditStore>,
    session_id: String,
    sheet_index: u32,
    row_start: u32,
    row_count: u32,
    col_start: u32,
    col_count: u32,
) -> Result<XlsxWindow, AppError> {
    blocking(move || {
        build_window(
            &store,
            &session_id,
            sheet_index,
            row_start,
            row_count,
            col_start,
            col_count,
        )
    })
    .await
}

pub async fn xlsx_cell_get_impl(
    store: Arc<XlsxEditStore>,
    session_id: String,
    sheet_index: u32,
    address: String,
) -> Result<XlsxCell, AppError> {
    blocking(move || cell_get(&store, &session_id, sheet_index, &address)).await
}

pub async fn xlsx_apply_patches_impl(
    store: Arc<XlsxEditStore>,
    session_id: String,
    patches: Vec<XlsxPatch>,
) -> Result<XlsxPatchResult, AppError> {
    blocking(move || apply_patches(&store, &session_id, &patches)).await
}

pub async fn xlsx_save_as_impl(
    store: Arc<XlsxEditStore>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<XlsxSaveResult, AppError> {
    blocking(move || {
        save_as(
            &store,
            &session_id,
            &PathBuf::from(&target_path),
            overwrite_existing.unwrap_or(false),
            &OfficeLimits::default(),
        )
    })
    .await
}

pub async fn xlsx_overwrite_impl(
    m2: Arc<M2Backend>,
    store: Arc<XlsxEditStore>,
    session_id: String,
    expected_fingerprint: String,
    acknowledge_warnings: Option<bool>,
) -> Result<XlsxSaveResult, AppError> {
    let store_for_block = store.clone();
    let session_for_block = session_id.clone();
    let res = blocking(move || {
        overwrite(
            &store_for_block,
            &session_for_block,
            &expected_fingerprint,
            acknowledge_warnings.unwrap_or(false),
            &m2.app_data_dir,
            &OfficeLimits::default(),
        )
    })
    .await?;
    // 登记一次自身写入，文件监听据此标记 selfWrite。
    if let Some((path, doc_key)) = store.session_source(&session_id) {
        quire_store::edit_text::record_self_write(&path, &doc_key, &res.fingerprint);
    }
    Ok(res)
}

pub async fn xlsx_edit_close_impl(
    store: Arc<XlsxEditStore>,
    session_id: String,
) -> Result<(), AppError> {
    blocking(move || {
        store.close(&session_id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn xlsx_edit_open(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    xlsx: State<'_, XlsxEditState>,
    doc_id: u64,
    rev: u32,
) -> Result<XlsxEditSession, AppError> {
    xlsx_edit_open_impl(
        state.ctx(),
        m2.backend()?,
        xlsx.store(),
        doc_id,
        rev,
    )
    .await
}

#[tauri::command]
pub async fn xlsx_read_window(
    xlsx: State<'_, XlsxEditState>,
    session_id: String,
    sheet_index: u32,
    row_start: u32,
    row_count: u32,
    col_start: u32,
    col_count: u32,
) -> Result<XlsxWindow, AppError> {
    xlsx_read_window_impl(
        xlsx.store(),
        session_id,
        sheet_index,
        row_start,
        row_count,
        col_start,
        col_count,
    )
    .await
}

#[tauri::command]
pub async fn xlsx_cell_get(
    xlsx: State<'_, XlsxEditState>,
    session_id: String,
    sheet_index: u32,
    address: String,
) -> Result<XlsxCell, AppError> {
    xlsx_cell_get_impl(xlsx.store(), session_id, sheet_index, address).await
}

#[tauri::command]
pub async fn xlsx_apply_patches(
    xlsx: State<'_, XlsxEditState>,
    session_id: String,
    patches: Vec<XlsxPatch>,
) -> Result<XlsxPatchResult, AppError> {
    xlsx_apply_patches_impl(xlsx.store(), session_id, patches).await
}

#[tauri::command]
pub async fn xlsx_save_as(
    xlsx: State<'_, XlsxEditState>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<XlsxSaveResult, AppError> {
    xlsx_save_as_impl(xlsx.store(), session_id, target_path, overwrite_existing).await
}

#[tauri::command]
pub async fn xlsx_overwrite(
    m2: State<'_, M2State>,
    xlsx: State<'_, XlsxEditState>,
    leases: State<'_, EditLeaseState>,
    session_id: String,
    expected_fingerprint: String,
    acknowledge_warnings: Option<bool>,
    lease_id: Option<String>,
) -> Result<XlsxSaveResult, AppError> {
    if let Some((_, doc_key)) = xlsx.store().session_source(&session_id) {
        leases
            .manager()
            .check_active(&doc_key, lease_id.as_deref())?;
    }
    xlsx_overwrite_impl(
        m2.backend()?,
        xlsx.store(),
        session_id,
        expected_fingerprint,
        acknowledge_warnings,
    )
    .await
}

#[tauri::command]
pub async fn xlsx_edit_close(
    xlsx: State<'_, XlsxEditState>,
    session_id: String,
) -> Result<(), AppError> {
    xlsx_edit_close_impl(xlsx.store(), session_id).await
}