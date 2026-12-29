//! M2-T4 命令：MD/TXT 草稿区、原子写回、另存为、备份恢复、外部变更监听与编辑设置。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use quire_core::AppError;
use quire_store::edit_text::{
    draft_delete as store_draft_delete, draft_get as store_draft_get, draft_put as store_draft_put,
    edit_settings_get as store_settings_get, edit_settings_set as store_settings_set,
    file_fingerprint as store_file_fingerprint, file_is_readonly as store_file_is_readonly,
    read_text_for_edit as store_read_text, restore_backup as store_restore_backup,
    save_text_document as store_save_text, save_text_document_as as store_save_as, Draft,
    DraftPutResult, EditSettings, FingerprintInfo, ReadOnlyInfo, RestoreResult, SaveAsResult,
    SaveResult, TextForEdit,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands_m2_store::document_resolve_impl;
use crate::commands_m3_library::EditLeaseState;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Default)]
pub struct EditWatchState {
    inner: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl EditWatchState {
    fn stop(&self, key: &str) {
        if let Some(flag) = self.inner.lock().unwrap_or_else(|e| e.into_inner()).remove(key) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileChangedPayload {
    doc_id: u64,
    doc_key: String,
    path: String,
    fingerprint: String,
    self_write: bool,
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

fn doc_path(ctx: &AppCtx, doc_id: u64, rev: u32) -> Result<PathBuf, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    Ok(snap.key.canonical_path.clone())
}

fn watch_key(path: &Path, doc_id: u64, rev: u32) -> String {
    format!("{doc_id}:{rev}:{}", path.to_string_lossy().to_ascii_lowercase())
}

/* ------------------------------ impl ------------------------------ */

pub async fn read_text_for_edit_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<TextForEdit, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2.clone(), doc_id, rev).await?;
    let doc_key = identity.doc_key.clone();
    let kind = identity.kind.clone();
    blocking(move || {
        let path = doc_path(&ctx, doc_id, rev)?;
        let mut out = store_read_text(&path, &doc_key)?;
        if kind == "code" {
            match quire_store::code_doc::detect_file(&path) {
                Ok(det) => {
                    if det.large_file {
                        out.read_only = true;
                        if out.read_only_reason.is_none() {
                            out.read_only_reason = Some("largeFile".into());
                        }
                    }
                    out.large_file = det.large_file;
                    out.language = det.language;
                }
                Err(_) => {
                    out.language = quire_store::code_doc::language_for_file(&path).map(|(id, _)| id);
                }
            }
        } else if kind == "html" {
            out.language = Some("html".to_string());
        }
        Ok(out)
    })
    .await
}

pub async fn save_text_document_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    content: String,
    encoding: Option<String>,
    newline: Option<String>,
    expected_fingerprint: String,
    mode: Option<String>,
) -> Result<SaveResult, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2.clone(), doc_id, rev).await?;
    let m2b = m2.clone();
    blocking(move || {
        let path = doc_path(&ctx, doc_id, rev)?;
        store_save_text(
            &m2b.app_data_dir,
            &path,
            &identity.doc_key,
            &content,
            encoding.as_deref(),
            newline.as_deref(),
            &expected_fingerprint,
            mode.as_deref(),
        )
    })
    .await
}

pub async fn save_text_document_as_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    target_path: String,
    content: String,
    encoding: Option<String>,
    newline: Option<String>,
    overwrite_existing: Option<bool>,
) -> Result<SaveAsResult, AppError> {
    blocking(move || {
        let src = doc_path(&ctx, doc_id, rev)?;
        let target = PathBuf::from(&target_path);
        let parent = target.parent().filter(|p| !p.as_os_str().is_empty());
        if let Some(parent) = parent {
            if !parent.exists() {
                return Err(AppError::not_found(format!("目标目录不存在：{}", parent.display())));
            }
        }
        store_save_as(
            &src,
            &target,
            &content,
            encoding.as_deref(),
            newline.as_deref(),
            overwrite_existing.unwrap_or(false),
        )
    })
    .await
}

pub async fn draft_put_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    content: String,
    base_fingerprint: String,
) -> Result<DraftPutResult, AppError> {
    blocking(move || {
        let canonical = m2
            .library
            .with_conn(|conn| quire_store::identity::get_document(conn, &doc_key))
            .ok()
            .map(|d| d.canonical_path);
        store_draft_put(
            &m2.app_data_dir,
            &doc_key,
            canonical.as_deref(),
            &content,
            &base_fingerprint,
            None,
            None,
            None,
        )
    })
    .await
}

pub async fn draft_get_impl(m2: Arc<M2Backend>, doc_key: String) -> Result<Option<Draft>, AppError> {
    blocking(move || store_draft_get(&m2.app_data_dir, &doc_key)).await
}

pub async fn draft_delete_impl(m2: Arc<M2Backend>, doc_key: String) -> Result<(), AppError> {
    blocking(move || store_draft_delete(&m2.app_data_dir, &doc_key)).await
}

pub async fn restore_backup_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    expected_fingerprint: String,
) -> Result<RestoreResult, AppError> {
    let identity = document_resolve_impl(ctx.clone(), m2.clone(), doc_id, rev).await?;
    let m2b = m2.clone();
    blocking(move || {
        let path = doc_path(&ctx, doc_id, rev)?;
        store_restore_backup(&m2b.app_data_dir, &path, &identity.doc_key, &expected_fingerprint)
    })
    .await
}

#[allow(clippy::too_many_arguments)]
fn start_watch(
    app: AppHandle,
    watch_state: &EditWatchState,
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<(), AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    let path = snap.key.canonical_path.clone();
    let fingerprint = quire_store::fingerprint_hex(&snap.bytes);
    let doc_key = document_resolve_blocking(&m2, &snap.key.canonical_path, &fingerprint, snap.kind)?;
    let key = watch_key(&path, doc_id, rev);
    watch_state.stop(&key);
    let stop = Arc::new(AtomicBool::new(false));
    watch_state
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, stop.clone());

    let parent = path
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| AppError::invalid_argument("文件没有父目录，无法监听"))?;
    let file_name = path.file_name().map(|n| n.to_os_string());
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let mut watcher: RecommendedWatcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let touches = event.paths.is_empty()
                || file_name.as_ref().map(|n| event.paths.iter().any(|p| p.file_name() == Some(n.as_os_str()))).unwrap_or(true);
            if touches {
                let _ = tx.send(());
            }
        }
    })
    .map_err(|e| AppError::io(format!("创建文件监听失败：{e}")))?;
    watcher
        .watch(&parent, RecursiveMode::NonRecursive)
        .map_err(|e| AppError::io(format!("监听目录失败：{e}")))?;

    std::thread::spawn(move || {
        let path_str = path.to_string_lossy().to_string();
        let mut baseline = store_file_fingerprint(&path).fingerprint;
        let mut last_self = false;
        let _keep_watcher = watcher;
        while !stop.load(Ordering::SeqCst) {
            match rx.recv_timeout(Duration::from_millis(300)) {
                Ok(()) => {
                    // 250ms 去抖合并连续事件
                    std::thread::sleep(Duration::from_millis(250));
                    while rx.try_recv().is_ok() {}
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    let info = store_file_fingerprint(&path);
                    if !info.exists || info.fingerprint == baseline {
                        continue;
                    }
                    baseline = info.fingerprint.clone();
                    let self_write = quire_store::edit_text::take_self_write(&path, &doc_key, &info.fingerprint);
                    last_self = self_write;
                    let payload = FileChangedPayload {
                        doc_id,
                        doc_key: doc_key.clone(),
                        path: path_str.clone(),
                        fingerprint: info.fingerprint.clone(),
                        self_write,
                    };
                    let _ = app.emit("quire://file-changed", payload);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        let _ = last_self;
    });
    Ok(())
}

fn document_resolve_blocking(
    m2: &M2Backend,
    path: &Path,
    fingerprint: &str,
    kind: quire_core::DocumentKind,
) -> Result<String, AppError> {
    let canonical = quire_store::identity::normalize_path(&path.display().to_string());
    let title = quire_store::identity::title_from_path(&canonical);
    let now = quire_store::now_iso_utc();
    let schema_kind = match kind {
        quire_core::DocumentKind::Markdown => "markdown",
        quire_core::DocumentKind::Text => "text",
        _ => "text",
    };
    let meta = std::fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    m2.library.with_conn(|conn| {
        let input = quire_store::identity::ResolveInput {
            canonical_path: &canonical,
            kind: schema_kind,
            blake3_hash: fingerprint,
            size_bytes: size,
            mtime_ns: 0,
            title: Some(&title),
            now: &now,
        };
        quire_store::identity::resolve_document(conn, &input).map(|o| o.doc_key)
    })
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn read_text_for_edit(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<TextForEdit, AppError> {
    read_text_for_edit_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}

#[tauri::command]
pub async fn save_text_document(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    leases: State<'_, EditLeaseState>,
    doc_id: u64,
    rev: u32,
    content: String,
    encoding: Option<String>,
    newline: Option<String>,
    expected_fingerprint: String,
    mode: Option<String>,
    lease_id: Option<String>,
) -> Result<SaveResult, AppError> {
    let backend = m2.backend()?;
    let identity = document_resolve_impl(state.ctx(), backend.clone(), doc_id, rev).await?;
    leases
        .manager()
        .check_active(&identity.doc_key, lease_id.as_deref())?;
    save_text_document_impl(
        state.ctx(),
        backend,
        doc_id,
        rev,
        content,
        encoding,
        newline,
        expected_fingerprint,
        mode,
    )
    .await
}

#[tauri::command]
pub async fn save_text_document_as(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    target_path: String,
    content: String,
    encoding: Option<String>,
    newline: Option<String>,
    overwrite_existing: Option<bool>,
) -> Result<SaveAsResult, AppError> {
    save_text_document_as_impl(
        state.ctx(),
        doc_id,
        rev,
        target_path,
        content,
        encoding,
        newline,
        overwrite_existing,
    )
    .await
}

#[tauri::command]
pub async fn draft_put(
    m2: State<'_, M2State>,
    doc_key: String,
    content: String,
    base_fingerprint: String,
) -> Result<DraftPutResult, AppError> {
    draft_put_impl(m2.backend()?, doc_key, content, base_fingerprint).await
}

#[tauri::command]
pub async fn draft_get(m2: State<'_, M2State>, doc_key: String) -> Result<Option<Draft>, AppError> {
    draft_get_impl(m2.backend()?, doc_key).await
}

#[tauri::command]
pub async fn draft_delete(m2: State<'_, M2State>, doc_key: String) -> Result<(), AppError> {
    draft_delete_impl(m2.backend()?, doc_key).await
}

#[tauri::command]
pub async fn file_fingerprint(
    state: State<'_, AppState>,
    doc_id: Option<u64>,
    rev: Option<u32>,
    path: Option<String>,
) -> Result<FingerprintInfo, AppError> {
    let ctx = state.ctx();
    blocking(move || match (doc_id, rev, path) {
        (Some(id), Some(r), _) => Ok(store_file_fingerprint(&doc_path(&ctx, id, r)?)),
        (_, _, Some(p)) => Ok(store_file_fingerprint(Path::new(&p))),
        _ => Err(AppError::invalid_argument("需要 docId+rev 或 path")),
    })
    .await
}

#[tauri::command]
pub async fn file_is_readonly(
    state: State<'_, AppState>,
    doc_id: Option<u64>,
    rev: Option<u32>,
    path: Option<String>,
) -> Result<ReadOnlyInfo, AppError> {
    let ctx = state.ctx();
    blocking(move || match (doc_id, rev, path) {
        (Some(id), Some(r), _) => Ok(store_file_is_readonly(&doc_path(&ctx, id, r)?)),
        (_, _, Some(p)) => Ok(store_file_is_readonly(Path::new(&p))),
        _ => Err(AppError::invalid_argument("需要 docId+rev 或 path")),
    })
    .await
}

#[tauri::command]
pub async fn restore_backup(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
    expected_fingerprint: String,
) -> Result<RestoreResult, AppError> {
    restore_backup_impl(state.ctx(), m2.backend()?, doc_id, rev, expected_fingerprint).await
}

#[tauri::command]
pub async fn watch_document(
    app: AppHandle,
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    watch: State<'_, EditWatchState>,
    doc_id: u64,
    rev: u32,
) -> Result<(), AppError> {
    start_watch(app, &watch, state.ctx(), m2.backend()?, doc_id, rev)
}

#[tauri::command]
pub async fn unwatch_document(
    state: State<'_, AppState>,
    watch: State<'_, EditWatchState>,
    doc_id: u64,
    rev: u32,
) -> Result<(), AppError> {
    if let Ok(path) = doc_path(&state.ctx(), doc_id, rev) {
        watch.stop(&watch_key(&path, doc_id, rev));
    }
    Ok(())
}

#[tauri::command]
pub async fn edit_settings_get(m2: State<'_, M2State>) -> Result<EditSettings, AppError> {
    let m2b = m2.backend()?;
    blocking(move || Ok(store_settings_get(&m2b.app_data_dir))).await
}

#[tauri::command]
pub async fn edit_settings_set(
    m2: State<'_, M2State>,
    auto_save_original: bool,
) -> Result<EditSettings, AppError> {
    let m2b = m2.backend()?;
    blocking(move || store_settings_set(&m2b.app_data_dir, auto_save_original)).await
}