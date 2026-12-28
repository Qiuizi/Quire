//! M2-T5 命令：PDF 页面操作（导出 / 选页导出 / 二次确认覆盖）与权限检测。

use serde::Serialize;
use quire_core::AppError;
use quire_pdf::page_ops::{apply_ops, extract_pages, permissions, post_check, PageOp};
use tauri::State;

use crate::commands_m2_store::document_resolve_impl;
use crate::commands_m3_library::EditLeaseState;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOpsResult {
    pub target_path: String,
    pub page_count: u32,
    pub fingerprint: String,
    pub backup_path: Option<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPermissions {
    pub encrypted: bool,
    pub signed: bool,
    pub page_ops_allowed: bool,
    pub overwrite_allowed: bool,
    pub reason: Option<String>,
}

async fn blocking<T, F>(f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(r) => r,
        Err(e) => Err(AppError::parse_failed(format!("后台任务异常：{e}"))),
    }
}

fn parse_ops(ops: serde_json::Value) -> Result<Vec<PageOp>, AppError> {
    serde_json::from_value(ops).map_err(|e| AppError::invalid_argument(format!("页面操作参数无效：{e}")))
}

fn same_file(a: &str, b: &str) -> bool {
    quire_store::identity::same_path(a, b)
}

pub async fn pdf_permissions_impl(ctx: AppCtx, doc_id: u64, rev: u32) -> Result<PdfPermissions, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let p = permissions(&snap.bytes);
        Ok(PdfPermissions {
            encrypted: p.encrypted,
            signed: p.signed,
            page_ops_allowed: p.page_ops_allowed,
            overwrite_allowed: p.overwrite_allowed,
            reason: p.reason,
        })
    })
    .await
}

pub async fn pdf_page_ops_export_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    ops: serde_json::Value,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<PdfOpsResult, AppError> {
    let ops = parse_ops(ops)?;
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let src_path = snap.key.canonical_path.display().to_string();
        if same_file(&src_path, &target_path) {
            return Err(AppError::invalid_argument("导出目标不能是原文件，请使用覆盖确认"));
        }
        let (out, warnings) = apply_ops(&snap.bytes, &ops)?;
        let mut probes = Vec::new();
        for op in &ops {
            match op {
                PageOp::Rotate { pages, .. } | PageOp::Delete { pages } => probes.extend(pages.iter().map(|p| *p as usize)),
                PageOp::Reorder { order } => probes.extend(order.iter().take(1).map(|p| *p as usize)),
                PageOp::Insert { at, .. } => probes.push(*at as usize),
            }
        }
        let count = post_check(&out, quire_pdf::page_ops::expected_count_from_ops(&snap.bytes, &ops)?, &probes)?;
        let _ = count;
        let target = std::path::Path::new(&target_path);
        if let Some(parent) = target.parent() {
            if !parent.exists() {
                return Err(AppError::not_found(format!("目标目录不存在：{}", parent.display())));
            }
        }
        quire_store::atomic_file::atomic_write_checked(target, &out, overwrite_existing.unwrap_or(false))?;
        Ok(PdfOpsResult {
            target_path,
            page_count: count,
            fingerprint: quire_store::fingerprint_hex(&out),
            backup_path: None,
            warnings,
        })
    })
    .await
}

pub async fn pdf_extract_pages_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    pages: Vec<u32>,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<PdfOpsResult, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let src_path = snap.key.canonical_path.display().to_string();
        if same_file(&src_path, &target_path) {
            return Err(AppError::invalid_argument("导出目标不能是原文件"));
        }
        let (out, warnings) = extract_pages(&snap.bytes, &pages)?;
        let expected = pages.iter().copied().collect::<std::collections::BTreeSet<_>>().len();
        let probes: Vec<usize> = pages.iter().map(|p| *p as usize).collect();
        let count = post_check(&out, expected, &probes)?;
        let target = std::path::Path::new(&target_path);
        if let Some(parent) = target.parent() {
            if !parent.exists() {
                return Err(AppError::not_found(format!("目标目录不存在：{}", parent.display())));
            }
        }
        quire_store::atomic_file::atomic_write_checked(target, &out, overwrite_existing.unwrap_or(false))?;
        Ok(PdfOpsResult {
            target_path,
            page_count: count,
            fingerprint: quire_store::fingerprint_hex(&out),
            backup_path: None,
            warnings,
        })
    })
    .await
}

pub async fn pdf_page_ops_overwrite_impl(
    ctx: AppCtx,
    m2: std::sync::Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    ops: serde_json::Value,
    expected_fingerprint: String,
) -> Result<PdfOpsResult, AppError> {
    let ops = parse_ops(ops)?;
    let identity = document_resolve_impl(ctx.clone(), m2.clone(), doc_id, rev).await?;
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let perm = permissions(&snap.bytes);
        if perm.encrypted {
            return Err(AppError::UnsupportedFormat { message: "加密 PDF 不支持页面操作".into(), reason: Some("encrypted".into()) });
        }
        if !perm.overwrite_allowed {
            return Err(AppError::read_only("带数字签名的 PDF 不允许覆盖原件，请导出为新文件"));
        }
        let disk = std::fs::read(&snap.key.canonical_path).map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
        if quire_store::edit_text::file_is_readonly(&snap.key.canonical_path).read_only {
            return Err(AppError::read_only("文件为只读，无法覆盖原件"));
        }
        let disk_fp = quire_store::fingerprint_hex(&disk);
        if disk_fp != expected_fingerprint {
            return Err(AppError::conflict(disk_fp.clone()));
        }
        let (out, warnings) = apply_ops(&snap.bytes, &ops)?;
        let mut probes = Vec::new();
        for op in &ops {
            match op {
                PageOp::Rotate { pages, .. } | PageOp::Delete { pages } => probes.extend(pages.iter().map(|p| *p as usize)),
                PageOp::Reorder { order } => probes.extend(order.iter().take(1).map(|p| *p as usize)),
                PageOp::Insert { at, .. } => probes.push(*at as usize),
            }
        }
        let count = post_check(&out, quire_pdf::page_ops::expected_count_from_ops(&snap.bytes, &ops)?, &probes)?;
        let backup = quire_store::edit_text::backup_current_file(&m2.app_data_dir, &identity.doc_key, &disk)?;
        quire_store::atomic_file::atomic_write(&snap.key.canonical_path, &out)?;
        let fp = quire_store::fingerprint_hex(&out);
        quire_store::edit_text::record_self_write(&snap.key.canonical_path, &identity.doc_key, &fp);
        Ok(PdfOpsResult {
            target_path: snap.key.canonical_path.display().to_string(),
            page_count: count,
            fingerprint: fp,
            backup_path: Some(backup.display().to_string()),
            warnings,
        })
    })
    .await
}

#[tauri::command]
pub async fn pdf_page_ops_export(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    ops: serde_json::Value,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<PdfOpsResult, AppError> {
    pdf_page_ops_export_impl(state.ctx(), doc_id, rev, ops, target_path, overwrite_existing).await
}

#[tauri::command]
pub async fn pdf_page_ops_overwrite(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    leases: State<'_, EditLeaseState>,
    doc_id: u64,
    rev: u32,
    ops: serde_json::Value,
    expected_fingerprint: String,
    lease_id: Option<String>,
) -> Result<PdfOpsResult, AppError> {
    let backend = m2.backend()?;
    let identity = document_resolve_impl(state.ctx(), backend.clone(), doc_id, rev).await?;
    leases
        .manager()
        .check_active(&identity.doc_key, lease_id.as_deref())?;
    pdf_page_ops_overwrite_impl(state.ctx(), backend, doc_id, rev, ops, expected_fingerprint).await
}

#[tauri::command]
pub async fn pdf_extract_pages(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    pages: Vec<u32>,
    target_path: String,
    overwrite_existing: Option<bool>,
) -> Result<PdfOpsResult, AppError> {
    pdf_extract_pages_impl(state.ctx(), doc_id, rev, pages, target_path, overwrite_existing).await
}

#[tauri::command]
pub async fn pdf_permissions(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<PdfPermissions, AppError> {
    pdf_permissions_impl(state.ctx(), doc_id, rev).await
}