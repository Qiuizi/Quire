//! M3-T2 命令：PDF 批注检查 / 导出新 PDF / 取消导出（D4：不提供覆盖命令）。

use std::io::Write;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use quire_core::AppError;
use quire_pdf::pdf_annot::{
    self, PdfAnnotExportStats, PdfAnnotInput, PdfAnnotInspect, SkippedAnnot,
};
use quire_store::anchor::Anchor;
use quire_store::annotations::{list_annotations, Annotation};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotWriteResult {
    pub target_path: String,
    pub fingerprint: String,
    pub backup_path: Option<String>,
    pub written: u32,
    pub removed_previous: u32,
    pub preserved_third_party: u32,
    pub skipped: Vec<SkippedAnnot>,
    pub verified: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotCancelResult {
    pub cancelled: bool,
}

fn doc_key_for_path(m2: &M2Backend, path: &Path) -> Result<Option<String>, AppError> {
    let p = path.display().to_string();
    m2.library
        .with_conn(|conn| Ok(quire_store::identity::find_by_path(conn, &p)?.map(|d| d.doc_key)))
}

pub(crate) fn annotations_for_path(m2: &M2Backend, path: &Path) -> Result<Vec<Annotation>, AppError> {
    let Some(doc_key) = doc_key_for_path(m2, path)? else {
        return Ok(Vec::new());
    };
    m2.library.with_conn(|conn| list_annotations(conn, &doc_key))
}

pub(crate) fn to_input(a: &Annotation) -> PdfAnnotInput {
    let (page, rects) = match &a.anchor {
        Some(Anchor::Pdf { page, rects, .. }) => (Some(*page), rects.clone()),
        _ => (None, Vec::new()),
    };
    PdfAnnotInput {
        id: a.id.clone(),
        kind: a.kind.clone(),
        color: a.color.clone(),
        quote: a.quote.clone(),
        note: a.note.clone(),
        page,
        rects,
    }
}

pub async fn pdf_annotations_inspect_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<PdfAnnotInspect, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let annotations = annotations_for_path(&m2, &snap.key.canonical_path)?;
        let inputs: Vec<PdfAnnotInput> = annotations.iter().map(to_input).collect();
        pdf_annot::inspect(&snap.bytes, &inputs)
    })
    .await
}

struct Progress<'a> {
    app: Option<&'a AppHandle>,
    request_id: Option<&'a str>,
}

impl<'a> Progress<'a> {
    fn emit(&self, phase: &str, done: u32, total: u32) {
        if let (Some(app), Some(request_id)) = (self.app, self.request_id) {
            let _ = app.emit(
                "quire://task-progress",
                serde_json::json!({
                    "requestId": request_id,
                    "phase": phase,
                    "done": done,
                    "total": total,
                }),
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn pdf_annotations_export_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    ids: Option<Vec<String>>,
    overwrite_existing: Option<bool>,
    request_id: Option<String>,
    app: Option<AppHandle>,
) -> Result<PdfAnnotWriteResult, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let src_path = snap.key.canonical_path.display().to_string();
        if quire_store::identity::same_path(&src_path, &target_path) {
            return Err(AppError::invalid_argument(
                "PDF 批注只能导出为新文件，不能指向原文件",
            ));
        }
        let overwrite = overwrite_existing.unwrap_or(false);
        let target = Path::new(&target_path);
        if target.exists() && !overwrite {
            return Err(AppError::target_exists(target_path.clone()));
        }
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                return Err(AppError::not_found(format!(
                    "目标目录不存在：{}",
                    parent.display()
                )));
            }
        }
        let flag = request_id
            .as_deref()
            .map(|rid| m2.cancels.register(rid));
        let cancelled = |flag: &Option<Arc<std::sync::atomic::AtomicBool>>| {
            flag.as_ref()
                .is_some_and(|f| f.load(Ordering::SeqCst))
        };
        let progress = Progress {
            app: app.as_ref(),
            request_id: request_id.as_deref(),
        };
        let cleanup = |temp: &Option<std::path::PathBuf>| {
            if let Some(p) = temp {
                let _ = std::fs::remove_file(p);
            }
        };
        let result = (|| -> Result<PdfAnnotWriteResult, AppError> {
            let annotations = annotations_for_path(&m2, &snap.key.canonical_path)?;
            let inputs: Vec<PdfAnnotInput> = annotations.iter().map(to_input).collect();
            let total = inputs.len() as u32;
            progress.emit("prepare", 0, total);
            if cancelled(&flag) {
                return Err(AppError::render_cancelled());
            }
            let ids_slice = ids.as_deref();
            let (out, stats): (Vec<u8>, PdfAnnotExportStats) = pdf_annot::apply_annotations(
                &snap.bytes,
                &inputs,
                ids_slice,
                "Quire",
                &quire_store::now_iso_utc(),
            )?;
            progress.emit("write", stats.written, total);
            if cancelled(&flag) {
                return Err(AppError::render_cancelled());
            }

            // 同目录临时文件：写入 → sync_all → 回读校验 → hayro 抽检；失败或取消即删除。
            let parent = target
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."));
            let uniq = format!(
                ".quire-annot-{}-{}.tmp",
                std::process::id(),
                quire_store::now_iso_utc()
                    .chars()
                    .filter(|c| c.is_ascii_digit())
                    .collect::<String>()
            );
            let temp_path = parent.join(uniq);
            let mut temp_holder = Some(temp_path.clone());
            {
                let mut f = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&temp_path)
                    .map_err(|e| AppError::save_failed(format!("创建临时文件失败：{e}")))?;
                f.write_all(&out)
                    .map_err(|e| AppError::save_failed(format!("写入临时文件失败：{e}")))?;
                f.sync_all()
                    .map_err(|e| AppError::save_failed(format!("同步临时文件失败：{e}")))?;
            }
            let readback = std::fs::read(&temp_path)
                .map_err(|e| AppError::save_failed(format!("回读临时文件失败：{e}")))?;
            if cancelled(&flag) {
                cleanup(&temp_holder);
                return Err(AppError::render_cancelled());
            }
            progress.emit("verify", stats.written, total);
            let probe_limit = 10usize;
            pdf_annot::validate_output(
                &readback,
                stats.page_count,
                stats.written,
                stats.preserved_third_party,
                &stats.pages_with_annotations,
                probe_limit,
            )?;
            if cancelled(&flag) {
                cleanup(&temp_holder);
                return Err(AppError::render_cancelled());
            }
            quire_store::atomic_file::atomic_write_checked(target, &out, overwrite)?;
            cleanup(&temp_holder);
            temp_holder = None;
            let _ = temp_holder;
            let fingerprint = quire_store::fingerprint_hex(&out);
            progress.emit("done", stats.written, total);
            Ok(PdfAnnotWriteResult {
                target_path: target_path.clone(),
                fingerprint,
                backup_path: None,
                written: stats.written,
                removed_previous: stats.removed_previous,
                preserved_third_party: stats.preserved_third_party,
                skipped: stats.skipped,
                verified: true,
                warnings: stats.warnings,
            })
        })();
        if let Some(rid) = request_id.as_deref() {
            m2.cancels.remove(rid);
        }
        result
    })
    .await
}

pub async fn pdf_annotations_export_cancel_impl(
    m2: Arc<M2Backend>,
    request_id: String,
) -> Result<PdfAnnotCancelResult, AppError> {
    blocking(move || {
        Ok(PdfAnnotCancelResult {
            cancelled: m2.cancels.cancel(&request_id),
        })
    })
    .await
}

#[tauri::command]
pub async fn pdf_annotations_inspect(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<PdfAnnotInspect, AppError> {
    pdf_annotations_inspect_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}

#[tauri::command]
pub async fn pdf_annotations_export(
    app: AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    ids: Option<Vec<String>>,
    overwrite_existing: Option<bool>,
    request_id: Option<String>,
) -> Result<PdfAnnotWriteResult, AppError> {
    pdf_annotations_export_impl(
        state.ctx(),
        m2.backend()?,
        doc_id,
        rev,
        target_path,
        ids,
        overwrite_existing,
        request_id,
        Some(app),
    )
    .await
}

#[tauri::command]
pub async fn pdf_annotations_export_cancel(
    m2: State<'_, M2State>,
    request_id: String,
) -> Result<PdfAnnotCancelResult, AppError> {
    pdf_annotations_export_cancel_impl(m2.backend()?, request_id).await
}