//! M3-T5 命令：流式 CSV/TSV 会话编辑（7 个命令中的 6 个）与 `code_detect`。

use std::path::PathBuf;
use std::sync::Arc;

use quire_core::AppError;
use quire_store::code_doc::{self, CodeDetectResult};
use quire_store::csv_doc::{
    CsvApplyResult, CsvEditStore, CsvOpenOptions, CsvOpenResult, CsvPatch, CsvSaveResult,
    CsvWindow,
};
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::commands_m3_library::EditLeaseState;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Clone, Default)]
pub struct CsvEditState(pub Arc<CsvEditStore>);

impl CsvEditState {
    pub fn store(&self) -> Arc<CsvEditStore> {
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

#[allow(clippy::too_many_arguments)]
pub async fn csv_open_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    store: Arc<CsvEditStore>,
    doc_id: u64,
    rev: u32,
    delimiter: Option<String>,
    encoding: Option<String>,
    has_header: Option<bool>,
) -> Result<CsvOpenResult, AppError> {
    let identity = document_resolve_impl(ctx, m2, doc_id, rev).await?;
    if identity.kind != "csv" {
        return Err(AppError::unsupported_format(format!(
            "当前文档不是 CSV/TSV（kind = {}）",
            identity.kind
        )));
    }
    let options = CsvOpenOptions {
        delimiter,
        encoding,
        has_header,
    };
    let doc_key = identity.doc_key;
    let path = PathBuf::from(identity.canonical_path);
    blocking(move || store.open(&doc_key, &path, options)).await
}

pub async fn csv_read_window_impl(
    store: Arc<CsvEditStore>,
    session_id: String,
    row_start: u32,
    row_count: u32,
    col_start: Option<u32>,
    col_count: Option<u32>,
) -> Result<CsvWindow, AppError> {
    blocking(move || store.read_window(&session_id, row_start, row_count, col_start, col_count)).await
}

pub async fn csv_apply_patches_impl(
    store: Arc<CsvEditStore>,
    session_id: String,
    patches: Vec<CsvPatch>,
) -> Result<CsvApplyResult, AppError> {
    blocking(move || store.apply_patches(&session_id, &patches)).await
}

pub async fn csv_save_as_impl(
    store: Arc<CsvEditStore>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<CsvSaveResult, AppError> {
    blocking(move || {
        store.save_as(
            &session_id,
            &PathBuf::from(target_path),
            overwrite_existing.unwrap_or(false),
        )
    })
    .await
}

pub async fn csv_overwrite_impl(
    m2: Arc<M2Backend>,
    store: Arc<CsvEditStore>,
    leases: Arc<quire_store::m3_lease::EditLeaseManager>,
    session_id: String,
    expected_fingerprint: String,
    lease_id: Option<String>,
) -> Result<CsvSaveResult, AppError> {
    let doc_key = store.doc_key(&session_id)?;
    leases.check_active(&doc_key, lease_id.as_deref())?;
    let app_data_dir = m2.app_data_dir.clone();
    blocking(move || store.overwrite(&session_id, &expected_fingerprint, &app_data_dir, &doc_key)).await
}

pub async fn csv_close_impl(store: Arc<CsvEditStore>, session_id: String) -> Result<(), AppError> {
    blocking(move || store.close(&session_id)).await
}

pub async fn code_detect_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<CodeDetectResult, AppError> {
    let identity = document_resolve_impl(ctx, m2, doc_id, rev).await?;
    let path = PathBuf::from(identity.canonical_path);
    blocking(move || code_doc::detect_file(&path)).await
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn csv_open(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    csv_state: State<'_, CsvEditState>,
    doc_id: u64,
    rev: u32,
    delimiter: Option<String>,
    encoding: Option<String>,
    has_header: Option<bool>,
) -> Result<CsvOpenResult, AppError> {
    csv_open_impl(
        state.ctx(),
        m2.backend()?,
        csv_state.store(),
        doc_id,
        rev,
        delimiter,
        encoding,
        has_header,
    )
    .await
}

#[tauri::command]
pub async fn csv_read_window(
    csv_state: State<'_, CsvEditState>,
    session_id: String,
    row_start: u32,
    row_count: u32,
    col_start: Option<u32>,
    col_count: Option<u32>,
) -> Result<CsvWindow, AppError> {
    csv_read_window_impl(
        csv_state.store(),
        session_id,
        row_start,
        row_count,
        col_start,
        col_count,
    )
    .await
}

#[tauri::command]
pub async fn csv_apply_patches(
    csv_state: State<'_, CsvEditState>,
    session_id: String,
    patches: Vec<CsvPatch>,
) -> Result<CsvApplyResult, AppError> {
    csv_apply_patches_impl(csv_state.store(), session_id, patches).await
}

#[tauri::command]
pub async fn csv_save_as(
    csv_state: State<'_, CsvEditState>,
    session_id: String,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<CsvSaveResult, AppError> {
    csv_save_as_impl(csv_state.store(), session_id, target_path, overwrite_existing).await
}

#[tauri::command]
pub async fn csv_overwrite(
    m2: State<'_, M2State>,
    csv_state: State<'_, CsvEditState>,
    leases: State<'_, EditLeaseState>,
    session_id: String,
    expected_fingerprint: String,
    lease_id: Option<String>,
) -> Result<CsvSaveResult, AppError> {
    csv_overwrite_impl(
        m2.backend()?,
        csv_state.store(),
        leases.manager(),
        session_id,
        expected_fingerprint,
        lease_id,
    )
    .await
}

#[tauri::command]
pub async fn csv_close(
    csv_state: State<'_, CsvEditState>,
    session_id: String,
) -> Result<(), AppError> {
    csv_close_impl(csv_state.store(), session_id).await
}

#[tauri::command]
pub async fn code_detect(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<CodeDetectResult, AppError> {
    code_detect_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}