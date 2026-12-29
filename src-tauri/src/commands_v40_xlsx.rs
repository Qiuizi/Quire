//! v0.4.0 B9：XLSX 冻结与筛选信息只读查询。

use std::sync::Arc;

use quire_core::AppError;
use quire_office_meta::xlsx::XlsxViewInfo;
use quire_office_meta::OfficeLimits;
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

pub async fn xlsx_get_view_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    sheet_index: u32,
) -> Result<XlsxViewInfo, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2, doc_id, rev).await?;
    if identity.kind != "xlsx" {
        return Err(AppError::unsupported_format(format!(
            "xlsx_get_view 不支持文档类型：{}",
            identity.kind
        )));
    }
    tokio::task::spawn_blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        quire_office_meta::xlsx::xlsx_view_info(&snap.bytes, sheet_index, &OfficeLimits::default())
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("xlsx_get_view 任务异常：{e}")))?
}

#[tauri::command]
pub async fn xlsx_get_view(
    state: State<'_, AppState>,
    m2: State<'_, crate::m2_state::M2State>,
    doc_id: u64,
    rev: u32,
    sheet_index: u32,
) -> Result<XlsxViewInfo, AppError> {
    xlsx_get_view_impl(state.ctx(), m2.backend()?, doc_id, rev, sheet_index).await
}