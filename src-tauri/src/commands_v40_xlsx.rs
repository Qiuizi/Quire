//! v0.4.0 B9：XLSX 冻结与筛选信息只读查询。

use std::sync::Arc;

use quire_core::AppError;
use quire_office_meta::xlsx::XlsxViewInfo;
use quire_office_meta::OfficeLimits;
use serde::{Deserialize, Serialize};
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
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelResult {
    pub cancelled: bool,
}

#[tauri::command]
pub async fn xlsx_recalculate(
    app: tauri::AppHandle,
    m2: State<'_, crate::m2_state::M2State>,
    xlsx: State<'_, crate::commands_m2_xlsx_edit::XlsxEditState>,
    session_id: String,
    sheet_indexes: Option<Vec<u32>>,
    request_id: Option<String>,
) -> Result<quire_office_meta::xlsx_edit::XlsxRecalcResult, AppError> {
    use tauri::Emitter;
    let backend = m2.backend()?;
    let store = xlsx.store();
    let rid_after = request_id.clone();
    let flag = request_id.as_ref().map(|rid| backend.cancels.register(rid));
    let app2 = app.clone();
    let rid2 = request_id.clone();
    let res = tokio::task::spawn_blocking(move || {
        let progress = |phase: &str, done: u32, total: u32| {
            if let Some(rid) = &rid2 {
                let _ = app2.emit(
                    "quire://task-progress",
                    serde_json::json!({ "requestId": rid, "phase": phase, "done": done, "total": total }),
                );
            }
        };
        let cb: Option<&dyn Fn(&str, u32, u32)> = if rid2.is_some() { Some(&progress) } else { None };
        quire_office_meta::xlsx_edit::recalc::recalculate_session(
            &store,
            &session_id,
            sheet_indexes.as_deref(),
            request_id.clone(),
            false,
            flag,
            cb,
        )
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("xlsx_recalculate 任务异常：{e}")))?;
    if let Some(rid) = rid_after.as_ref() {
        backend.cancels.remove(rid);
    }
    res
}

#[tauri::command]
pub async fn xlsx_recalculate_cancel(
    m2: State<'_, crate::m2_state::M2State>,
    request_id: String,
) -> Result<CancelResult, AppError> {
    let cancelled = m2.backend()?.cancels.cancel(&request_id);
    Ok(CancelResult { cancelled })
}

#[tauri::command]
pub async fn xlsx_recalc_errors(
    xlsx: State<'_, crate::commands_m2_xlsx_edit::XlsxEditState>,
    session_id: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<quire_office_meta::xlsx_edit::XlsxRecalcErrors, AppError> {
    let store = xlsx.store();
    tokio::task::spawn_blocking(move || {
        quire_office_meta::xlsx_edit::recalc::recalc_errors(&store, &session_id, offset, limit)
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("xlsx_recalc_errors 任务异常：{e}")))?
}

#[tauri::command]
pub async fn xlsx_function_catalog() -> Result<Vec<quire_office_meta::xlsx_edit::XlsxFunctionInfo>, AppError> {
    Ok(quire_office_meta::xlsx_edit::recalc::function_catalog())
}
