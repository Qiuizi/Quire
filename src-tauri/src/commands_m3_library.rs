//! M3-T1 命令：书库列表 / 收藏 / 标签 / 导入预览 / 分屏布局 / 伴读笔记 / 编辑租约。

use std::path::PathBuf;
use std::sync::Arc;

use quire_core::AppError;
use quire_store::identity;
use quire_store::m3_lease::{
    EditLeaseManager, LeaseAcquireResult, LeaseChange, LeaseChangedEvent,
};
use quire_store::m3_library::{
    self, CompanionNote, LibraryImportResult, LibraryItem, LibraryListPage, LibraryListQuery,
    LibraryPreview, LibraryTag, WorkspaceLayout,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::m2_index;
use crate::m2_state::{M2Backend, M2State};

pub const EDIT_LEASE_EVENT: &str = "quire://edit-lease-changed";

#[derive(Clone, Default)]
pub struct EditLeaseState(pub Arc<EditLeaseManager>);

impl EditLeaseState {
    pub fn manager(&self) -> Arc<EditLeaseManager> {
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListFilter {
    #[serde(default)]
    pub starred: Option<bool>,
    #[serde(default)]
    pub tag_ids: Vec<i64>,
    #[serde(default)]
    pub tag_match: Option<String>,
    #[serde(default)]
    pub kinds: Vec<String>,
    #[serde(default)]
    pub query: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTagDeleted {
    pub tag_id: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocTagsSetResult {
    pub doc_key: String,
    pub tags: Vec<LibraryTag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionUnbindResult {
    pub source_doc_key: String,
    pub unbound: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayoutPutResult {
    pub updated_at: String,
}

/* ------------------------------ 书库 ------------------------------ */

pub async fn library_list_impl(
    m2: Arc<M2Backend>,
    filter: Option<LibraryListFilter>,
    sort: Option<String>,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<LibraryListPage, AppError> {
    let f = filter.unwrap_or_default();
    let query = LibraryListQuery {
        limit: Some(limit.unwrap_or(50)),
        cursor,
        sort,
        starred: f.starred,
        tag_ids: f.tag_ids,
        tag_match: f.tag_match,
        kinds: f.kinds,
        query: f.query,
    };
    blocking(move || m2.library.with_conn(|conn| m3_library::library_list(conn, &query))).await
}

pub async fn library_set_starred_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    starred: bool,
) -> Result<LibraryItem, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| m3_library::set_starred(conn, &doc_key, starred, &now))
    })
    .await
}

pub async fn library_tags_list_impl(m2: Arc<M2Backend>) -> Result<Vec<LibraryTag>, AppError> {
    blocking(move || m2.library.with_conn(|conn| m3_library::list_tags(conn))).await
}

pub async fn library_tags_create_impl(
    m2: Arc<M2Backend>,
    name: String,
    color: Option<String>,
) -> Result<LibraryTag, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| m3_library::create_tag(conn, &name, color.as_deref(), &now))
    })
    .await
}

pub async fn library_tags_rename_impl(
    m2: Arc<M2Backend>,
    tag_id: i64,
    name: String,
) -> Result<LibraryTag, AppError> {
    blocking(move || {
        m2.library
            .with_conn(|conn| m3_library::rename_tag(conn, tag_id, &name))
    })
    .await
}

pub async fn library_tags_delete_impl(
    m2: Arc<M2Backend>,
    tag_id: i64,
) -> Result<LibraryTagDeleted, AppError> {
    blocking(move || {
        m2.library.with_conn(|conn| {
            m3_library::delete_tag(conn, tag_id)?;
            Ok(LibraryTagDeleted {
                tag_id,
                deleted: true,
            })
        })
    })
    .await
}

pub async fn library_doc_tags_set_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    tag_ids: Vec<i64>,
) -> Result<DocTagsSetResult, AppError> {
    blocking(move || {
        let tags = m2
            .library
            .with_conn(|conn| m3_library::set_doc_tags(conn, &doc_key, &tag_ids))?;
        Ok(DocTagsSetResult { doc_key, tags })
    })
    .await
}

pub async fn library_import_impl(
    m2: Arc<M2Backend>,
    paths: Vec<String>,
    recursive: Option<bool>,
) -> Result<LibraryImportResult, AppError> {
    let recursive = recursive.unwrap_or(true);
    let m2_for_block = m2.clone();
    let result = blocking(move || {
        let now = quire_store::now_iso_utc();
        m3_library::import_paths(&m2_for_block.library, &paths, recursive, &now)
    })
    .await?;
    // 导入成功后把新文档排入后台索引队列（重复导入不会重复入队）。
    for item in &result.imported {
        if let Ok(Some(doc)) = m2
            .library
            .with_conn(|conn| identity::find_document(conn, &item.doc_key))
        {
            m2_index::enqueue_current_doc(
                &m2.queue,
                &m2.index,
                &doc.doc_key,
                &doc.canonical_path,
                &doc.kind,
                &doc.blake3_hash,
            );
        }
    }
    Ok(result)
}

pub async fn library_preview_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    max_lines: Option<u32>,
) -> Result<LibraryPreview, AppError> {
    blocking(move || {
        m2.library
            .with_conn(|conn| m3_library::library_preview(conn, &doc_key, max_lines))
    })
    .await
}

/* ------------------------------ 布局 ------------------------------ */

pub async fn workspace_layout_get_impl(
    m2: Arc<M2Backend>,
    window_label: Option<String>,
) -> Result<Option<WorkspaceLayout>, AppError> {
    let key = window_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string();
    blocking(move || {
        m2.library.with_conn(|conn| {
            let layout = m3_library::workspace_layout_get(conn, &key)?.map(|(l, _)| l);
            // M3-T6：启动恢复布局时对找不到原文件的文档安全标记 missing = 1，不因缺文件报错。
            if let Some(l) = &layout {
                for pane in [l.primary.as_ref(), l.secondary.as_ref()].into_iter().flatten() {
                    if let Some(doc_key) = pane.doc_key.as_deref() {
                        if let Ok(Some(doc)) = identity::find_document(conn, doc_key) {
                            if !std::path::Path::new(&doc.canonical_path).exists() {
                                let _ = identity::mark_missing(conn, doc_key);
                            }
                        }
                    }
                }
            }
            Ok(layout)
        })
    })
    .await
}

pub async fn workspace_layout_put_impl(
    m2: Arc<M2Backend>,
    window_label: Option<String>,
    layout: WorkspaceLayout,
) -> Result<WorkspaceLayoutPutResult, AppError> {
    let key = window_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string();
    blocking(move || {
        let now = quire_store::now_iso_utc();
        let updated_at = m2.library.with_conn(|conn| {
            m3_library::workspace_layout_put(conn, &key, &layout, &now)
        })?;
        Ok(WorkspaceLayoutPutResult { updated_at })
    })
    .await
}

/* ------------------------------ 伴读笔记 ------------------------------ */

pub async fn companion_note_get_impl(
    m2: Arc<M2Backend>,
    source_doc_key: String,
) -> Result<Option<CompanionNote>, AppError> {
    blocking(move || {
        m2.library
            .with_conn(|conn| m3_library::companion_note_get(conn, &source_doc_key))
    })
    .await
}

pub async fn companion_note_create_impl(
    m2: Arc<M2Backend>,
    source_doc_key: String,
    target_dir: Option<String>,
) -> Result<CompanionNote, AppError> {
    blocking(move || {
        let defaults = m2.app_data_dir.join("notes");
        let target = target_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let now = quire_store::now_iso_utc();
        m2.library.with_conn(|conn| {
            m3_library::companion_note_create(
                conn,
                &defaults,
                &source_doc_key,
                target.as_deref(),
                &now,
            )
        })
    })
    .await
}

pub async fn companion_note_bind_impl(
    m2: Arc<M2Backend>,
    source_doc_key: String,
    note_doc_key: Option<String>,
    note_path: Option<String>,
) -> Result<CompanionNote, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library.with_conn(|conn| {
            m3_library::companion_note_bind(
                conn,
                &source_doc_key,
                note_doc_key.as_deref(),
                note_path.as_deref(),
                &now,
            )
        })
    })
    .await
}

pub async fn companion_note_unbind_impl(
    m2: Arc<M2Backend>,
    source_doc_key: String,
) -> Result<CompanionUnbindResult, AppError> {
    blocking(move || {
        m2.library
            .with_conn(|conn| m3_library::companion_note_unbind(conn, &source_doc_key))?;
        Ok(CompanionUnbindResult {
            source_doc_key,
            unbound: true,
        })
    })
    .await
}

/* ------------------------------ 编辑租约 ------------------------------ */

pub async fn edit_lease_acquire_impl(
    m2: Arc<M2Backend>,
    leases: Arc<EditLeaseManager>,
    doc_key: String,
    holder_id: String,
    takeover: Option<bool>,
) -> Result<LeaseChange, AppError> {
    m2.library
        .with_conn(|conn| identity::get_document(conn, &doc_key).map(|_| ()))?;
    leases.acquire(&doc_key, &holder_id, takeover.unwrap_or(false))
}

pub async fn edit_lease_release_impl(
    leases: Arc<EditLeaseManager>,
    doc_key: String,
    lease_id: String,
) -> Result<LeaseChangedEvent, AppError> {
    leases.release(&doc_key, &lease_id)
}

fn emit_lease(app: &AppHandle, event: &LeaseChangedEvent) {
    let _ = app.emit(EDIT_LEASE_EVENT, event);
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn library_list(
    m2: State<'_, M2State>,
    filter: Option<LibraryListFilter>,
    sort: Option<String>,
    limit: u32,
    cursor: Option<String>,
) -> Result<LibraryListPage, AppError> {
    library_list_impl(m2.backend()?, filter, sort, Some(limit), cursor).await
}

#[tauri::command]
pub async fn library_set_starred(
    m2: State<'_, M2State>,
    doc_key: String,
    starred: bool,
) -> Result<LibraryItem, AppError> {
    library_set_starred_impl(m2.backend()?, doc_key, starred).await
}

#[tauri::command]
pub async fn library_tags_list(m2: State<'_, M2State>) -> Result<Vec<LibraryTag>, AppError> {
    library_tags_list_impl(m2.backend()?).await
}

#[tauri::command]
pub async fn library_tags_create(
    m2: State<'_, M2State>,
    name: String,
    color: Option<String>,
) -> Result<LibraryTag, AppError> {
    library_tags_create_impl(m2.backend()?, name, color).await
}

#[tauri::command]
pub async fn library_tags_rename(
    m2: State<'_, M2State>,
    tag_id: i64,
    name: String,
) -> Result<LibraryTag, AppError> {
    library_tags_rename_impl(m2.backend()?, tag_id, name).await
}

#[tauri::command]
pub async fn library_tags_delete(
    m2: State<'_, M2State>,
    tag_id: i64,
) -> Result<LibraryTagDeleted, AppError> {
    library_tags_delete_impl(m2.backend()?, tag_id).await
}

#[tauri::command]
pub async fn library_doc_tags_set(
    m2: State<'_, M2State>,
    doc_key: String,
    tag_ids: Vec<i64>,
) -> Result<DocTagsSetResult, AppError> {
    library_doc_tags_set_impl(m2.backend()?, doc_key, tag_ids).await
}

#[tauri::command]
pub async fn library_import(
    m2: State<'_, M2State>,
    paths: Vec<String>,
    recursive: Option<bool>,
) -> Result<LibraryImportResult, AppError> {
    library_import_impl(m2.backend()?, paths, recursive).await
}

#[tauri::command]
pub async fn library_preview(
    m2: State<'_, M2State>,
    doc_key: String,
    max_lines: Option<u32>,
) -> Result<LibraryPreview, AppError> {
    library_preview_impl(m2.backend()?, doc_key, max_lines).await
}

#[tauri::command]
pub async fn workspace_layout_get(
    m2: State<'_, M2State>,
    window_label: Option<String>,
) -> Result<Option<WorkspaceLayout>, AppError> {
    workspace_layout_get_impl(m2.backend()?, window_label).await
}

#[tauri::command]
pub async fn workspace_layout_put(
    m2: State<'_, M2State>,
    window_label: Option<String>,
    layout: WorkspaceLayout,
) -> Result<WorkspaceLayoutPutResult, AppError> {
    workspace_layout_put_impl(m2.backend()?, window_label, layout).await
}

#[tauri::command]
pub async fn companion_note_get(
    m2: State<'_, M2State>,
    source_doc_key: String,
) -> Result<Option<CompanionNote>, AppError> {
    companion_note_get_impl(m2.backend()?, source_doc_key).await
}

#[tauri::command]
pub async fn companion_note_create(
    m2: State<'_, M2State>,
    source_doc_key: String,
    target_dir: Option<String>,
) -> Result<CompanionNote, AppError> {
    companion_note_create_impl(m2.backend()?, source_doc_key, target_dir).await
}

#[tauri::command]
pub async fn companion_note_bind(
    m2: State<'_, M2State>,
    source_doc_key: String,
    note_doc_key: Option<String>,
    note_path: Option<String>,
) -> Result<CompanionNote, AppError> {
    companion_note_bind_impl(m2.backend()?, source_doc_key, note_doc_key, note_path).await
}

#[tauri::command]
pub async fn companion_note_unbind(
    m2: State<'_, M2State>,
    source_doc_key: String,
) -> Result<CompanionUnbindResult, AppError> {
    companion_note_unbind_impl(m2.backend()?, source_doc_key).await
}

#[tauri::command]
pub async fn edit_lease_acquire(
    app: AppHandle,
    m2: State<'_, M2State>,
    leases: State<'_, EditLeaseState>,
    doc_key: String,
    holder_id: String,
    takeover: Option<bool>,
) -> Result<LeaseAcquireResult, AppError> {
    let change = edit_lease_acquire_impl(
        m2.backend()?,
        leases.manager(),
        doc_key,
        holder_id,
        takeover,
    )
    .await?;
    if let Some(event) = &change.event {
        emit_lease(&app, event);
    }
    Ok(change.result)
}

#[tauri::command]
pub async fn edit_lease_release(
    app: AppHandle,
    leases: State<'_, EditLeaseState>,
    doc_key: String,
    lease_id: String,
) -> Result<(), AppError> {
    let event = edit_lease_release_impl(leases.manager(), doc_key, lease_id).await?;
    emit_lease(&app, &event);
    Ok(())
}