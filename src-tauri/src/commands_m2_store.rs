//! M2-T1 命令：文档身份解析、批注 / 书签 / 阅读进度、Markdown 摘录导出。
//!
//! 契约来源：`docs/m2/quire-m2-backend-plan.md` 第 6 节 / `docs/m2/quire-m2-backend-prompts.md` 第 0.5 节。
//! 所有命令 async，CPU / IO / SQLite 都在 `spawn_blocking` 中执行。

use std::path::Path;
use std::sync::Arc;

use quire_core::{AppError, DocumentKind};
use quire_store::annotations::{
    annotations_for_reanchor, delete_annotation, list_annotations, put_annotation,
    restore_annotation, update_reanchor_result, Annotation, AnnotationInput,
};
use quire_store::bookmarks::{delete_bookmark, list_bookmarks, put_bookmark, Bookmark, BookmarkInput};
use quire_store::export_markdown::{export_markdown_to_file, ExportOptions, ExportResult};
use quire_store::identity::{
    file_name_from_path, normalize_path, resolve_document, title_from_path,
    ResolveInput,
};
use quire_store::progress::{get_progress, put_progress, ReadingProgress};
use quire_store::reanchor::{reanchor_epub, reanchor_office, reanchor_pdf, reanchor_text};
use quire_store::{Anchor, LibraryDb};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

/* ------------------------------ 对外结构 ------------------------------ */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentIdentity {
    pub doc_key: String,
    pub kind: String,
    pub canonical_path: String,
    pub fingerprint: String,
    pub read_only: bool,
    pub relocated_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub id: String,
    pub deleted: bool,
}

/* ------------------------------ 辅助 ------------------------------ */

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

fn schema_kind_of(kind: DocumentKind) -> &'static str {
    match kind {
        DocumentKind::Pdf => "pdf",
        DocumentKind::Markdown => "markdown",
        DocumentKind::Text => "text",
        DocumentKind::Docx => "docx",
        DocumentKind::Pptx => "pptx",
        DocumentKind::Xlsx => "xlsx",
        DocumentKind::Csv => "csv",
        DocumentKind::Code => "code",
        DocumentKind::Epub => "epub",
        DocumentKind::Html => "html",
        DocumentKind::Image => "image",
        DocumentKind::Unknown => "unknown",
    }
}

/// 判断文件是否只读（Windows 上为只读属性；其他平台看权限位）。
fn path_read_only(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.permissions().readonly())
        .unwrap_or(false)
}

/// Markdown 文本里第 `line_no` 行（1 基）最近的上级标题。
fn nearest_markdown_heading(text: &str, line_no: u32) -> Option<String> {
    let mut current: Option<String> = None;
    for (i, line) in text.lines().enumerate() {
        if i as u32 + 1 > line_no {
            break;
        }
        let trimmed = line.trim_start();
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&hashes) {
            let rest = &trimmed[hashes..];
            if rest.starts_with(' ') || rest.starts_with('\t') {
                let title = rest.trim().trim_end_matches('#').trim();
                if !title.is_empty() {
                    current = Some(title.to_string());
                }
            }
        }
    }
    current
}

/// 读取文档当前字节对应的文本来源，供重新锚定使用。
/// Office（DOCX / PPTX / XLSX）使用 T3 抽取的纯文本流按 quote 匹配。
fn load_reanchor_source(ctx: &AppCtx, snap: &Arc<quire_docs::pool::Snapshot>) -> Option<ReanchorSource> {
    match snap.kind {
        DocumentKind::Markdown | DocumentKind::Text | DocumentKind::Code => {
            Some(ReanchorSource::Text(quire_core::decode_text(&snap.bytes).text))
        }
        DocumentKind::Pdf => {
            let handle = ctx.pdf_handle_for_snapshot(snap).ok()?;
            let mut pages = Vec::with_capacity(handle.info.page_count as usize);
            for p in 0..handle.info.page_count {
                let layer = handle.doc.page_text(p).ok()?;
                pages.push(layer.plain_text);
            }
            Some(ReanchorSource::PdfPages(pages))
        }
        DocumentKind::Docx | DocumentKind::Pptx | DocumentKind::Xlsx => {
            let kind = schema_kind_of(snap.kind);
            quire_store::text_source::office_plain_text(kind, &snap.bytes)
                .ok()
                .map(ReanchorSource::OfficeText)
        }
        DocumentKind::Epub => quire_store::text_source::epub_reanchor_chapters(&snap.bytes)
            .ok()
            .map(ReanchorSource::EpubChapters),
        _ => None,
    }
}

enum ReanchorSource {
    Text(String),
    PdfPages(Vec<String>),
    OfficeText(String),
    EpubChapters(Vec<(u32, String, String)>),
}

fn run_reanchor(library: &LibraryDb, doc_key: &str, fingerprint: &str, source: &Option<ReanchorSource>) {
    let Ok(items) = library.with_conn(|conn| annotations_for_reanchor(conn, doc_key)) else {
        return;
    };
    for item in items {
        if item.content_hash == fingerprint {
            continue;
        }
        let outcome = match source {
            Some(ReanchorSource::Text(text)) => {
                if let Some(anchor) = item.anchor.as_ref() {
                    let r = reanchor_text(anchor, &item.quote, item.quote_prefix.as_deref(), item.quote_suffix.as_deref(), text);
                    Some((r.anchor, r.state))
                } else {
                    // 没有结构化锚点时，用 quote 在源码里定位出新的文本锚点。
                    let base = Anchor::Text {
                        line_start: 1,
                        col_start: 1,
                        line_end: 1,
                        col_end: 1,
                        char_start: Some(0),
                        char_end: Some(0),
                        basis: "source".into(),
                    };
                    let r = reanchor_text(&base, &item.quote, item.quote_prefix.as_deref(), item.quote_suffix.as_deref(), text);
                    if r.state == "orphaned" {
                        Some((None, "orphaned"))
                    } else {
                        Some((r.anchor, r.state))
                    }
                }
            }
            Some(ReanchorSource::PdfPages(pages)) => {
                let anchor = item.anchor.as_ref().or_else(|| None);
                match anchor {
                    Some(a @ Anchor::Pdf { .. }) => {
                        let r = reanchor_pdf(a, &item.quote, item.quote_prefix.as_deref(), item.quote_suffix.as_deref(), pages);
                        Some((r.anchor, r.state))
                    }
                    _ => Some((item.anchor.clone(), "orphaned")),
                }
            }
            Some(ReanchorSource::OfficeText(text)) => match item.anchor.as_ref() {
                Some(a) => reanchor_office(a, &item.quote, Some(text))
                    .map(|r| (r.anchor, r.state)),
                None => {
                    if !item.quote.trim().is_empty() && text.contains(&item.quote) {
                        Some((None, "reanchored"))
                    } else {
                        Some((None, "orphaned"))
                    }
                }
            },
            Some(ReanchorSource::EpubChapters(chapters)) => match item.anchor.as_ref() {
                Some(a @ Anchor::Epub { .. }) => reanchor_epub(
                    a,
                    &item.quote,
                    item.quote_prefix.as_deref(),
                    item.quote_suffix.as_deref(),
                    chapters,
                )
                .map(|r| (r.anchor, r.state)),
                _ => Some((item.anchor.clone(), "orphaned")),
            },
            None => item
                .anchor
                .as_ref()
                .and_then(|a| reanchor_office(a, &item.quote, None))
                .map(|r| (r.anchor, r.state)),
        };
        let Some((new_anchor, state)) = outcome else {
            // 无法判断（Office 文本尚未接入）：保持原状态，等 T3 接入后再处理。
            continue;
        };
        let _ = library.with_conn(|conn| {
            update_reanchor_result(conn, &item.id, new_anchor.as_ref(), state, fingerprint)
        });
    }
}

/* ------------------------------ impl 层 ------------------------------ */

pub async fn document_resolve_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentIdentity, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let canonical_path = normalize_path(&snap.key.canonical_path.display().to_string());
        let fingerprint = quire_store::fingerprint_hex(&snap.bytes);
        let kind = schema_kind_of(snap.kind);
        let mtime_ns = snap.key.mtime_ns as i64;
        let title = title_from_path(&canonical_path);
        let now = quire_store::now_iso_utc();

        let outcome = m2.library.with_conn(|conn| {
            let input = ResolveInput {
                canonical_path: &canonical_path,
                kind,
                blake3_hash: &fingerprint,
                size_bytes: snap.size_bytes(),
                mtime_ns,
                title: Some(&title),
                now: &now,
            };
            resolve_document(conn, &input)
        })?;

        if outcome.content_changed {
            let source = load_reanchor_source(&ctx, &snap);
            run_reanchor(&m2.library, &outcome.doc_key, &fingerprint, &source);
        }
        // 全文索引：当前阅读文档插队优先。
        crate::m2_index::enqueue_current_doc(
            &m2.queue,
            &m2.index,
            &outcome.doc_key,
            &outcome.canonical_path,
            kind,
            &fingerprint,
        );

        Ok(DocumentIdentity {
            doc_key: outcome.doc_key,
            kind: outcome.kind,
            canonical_path: outcome.canonical_path.clone(),
            fingerprint,
            read_only: path_read_only(Path::new(&outcome.canonical_path)),
            relocated_from: outcome.relocated_from,
        })
    })
    .await
}

pub async fn annotations_list_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
) -> Result<Vec<Annotation>, AppError> {
    blocking(move || m2.library.with_conn(|conn| list_annotations(conn, &doc_key))).await
}

pub async fn annotations_put_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    annotation: serde_json::Value,
) -> Result<Annotation, AppError> {
    blocking(move || {
        let input = AnnotationInput::from_value(&annotation)?;
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| put_annotation(conn, &doc_key, &input, &now))
    })
    .await
}

pub async fn annotations_delete_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    id: String,
) -> Result<DeleteResult, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| delete_annotation(conn, &doc_key, &id, &now))?;
        Ok(DeleteResult {
            id,
            deleted: true,
        })
    })
    .await
}

pub async fn annotations_restore_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    id: String,
) -> Result<Annotation, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| restore_annotation(conn, &doc_key, &id, &now))
    })
    .await
}

pub async fn annotations_export_markdown_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    ids: Option<Vec<String>>,
    target_path: String,
    filtered: Option<bool>,
    overwrite_existing: Option<bool>,
) -> Result<ExportResult, AppError> {
    blocking(move || {
        let (doc, annotations) = m2.library.with_conn(|conn| {
            let doc = quire_store::identity::get_document(conn, &doc_key)?;
            let annotations = list_annotations(conn, &doc_key)?;
            Ok((doc, annotations))
        })?;
        let file_name = file_name_from_path(&doc.canonical_path);
        let title = doc
            .title
            .clone()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| title_from_path(&doc.canonical_path));
        let export_time = quire_store::local_export_time();

        // Markdown：按最近上级标题分组；TXT 无标题，回退文件名。
        let markdown_text = if doc.kind == "markdown" {
            std::fs::read(&doc.canonical_path)
                .ok()
                .map(|bytes| quire_core::decode_text(&bytes).text)
        } else {
            None
        };
        let epub_titles: Option<Vec<String>> = if doc.kind == "epub" {
            std::fs::read(&doc.canonical_path)
                .ok()
                .and_then(|bytes| quire_store::text_source::epub_chapter_titles(&bytes).ok())
        } else {
            None
        };
        let group_for = |a: &Annotation| -> Option<String> {
            match &a.anchor {
                Some(Anchor::Text { line_start, .. }) => markdown_text
                    .as_deref()
                    .and_then(|text| nearest_markdown_heading(text, *line_start)),
                Some(Anchor::Epub { spine_index, .. }) => epub_titles
                    .as_deref()
                    .and_then(|titles| titles.get(*spine_index as usize).cloned()),
                Some(Anchor::Csv { row, .. }) => Some(format!("第 {} 行", row + 1)),
                _ => None,
            }
        };
        let opts = ExportOptions {
            title: &title,
            file_name: &file_name,
            kind: &doc.kind,
            export_time: &export_time,
            filtered: filtered.unwrap_or(false),
            ids: ids.as_deref(),
            group_for: Some(&group_for),
        };
        export_markdown_to_file(
            &annotations,
            &opts,
            Path::new(&target_path),
            overwrite_existing.unwrap_or(false),
        )
    })
    .await
}

pub async fn bookmarks_list_impl(m2: Arc<M2Backend>, doc_key: String) -> Result<Vec<Bookmark>, AppError> {
    blocking(move || m2.library.with_conn(|conn| list_bookmarks(conn, &doc_key))).await
}

pub async fn bookmarks_put_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    bookmark: serde_json::Value,
) -> Result<Bookmark, AppError> {
    blocking(move || {
        let input = BookmarkInput::from_value(&bookmark)?;
        let now = quire_store::now_iso_utc();
        m2.library
            .with_conn(|conn| put_bookmark(conn, &doc_key, &input, &now))
    })
    .await
}

pub async fn bookmarks_delete_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    id: String,
) -> Result<DeleteResult, AppError> {
    blocking(move || {
        m2.library
            .with_conn(|conn| delete_bookmark(conn, &doc_key, &id))?;
        Ok(DeleteResult {
            id,
            deleted: true,
        })
    })
    .await
}

pub async fn reading_progress_get_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
) -> Result<Option<ReadingProgress>, AppError> {
    blocking(move || m2.library.with_conn(|conn| get_progress(conn, &doc_key))).await
}

pub async fn reading_progress_put_impl(
    m2: Arc<M2Backend>,
    doc_key: String,
    locator: serde_json::Value,
    progress: Option<f64>,
    zoom: Option<f64>,
) -> Result<ReadingProgress, AppError> {
    blocking(move || {
        let now = quire_store::now_iso_utc();
        m2.library.with_conn(|conn| {
            put_progress(conn, &doc_key, &locator, progress, zoom, &now)
        })
    })
    .await
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn document_resolve(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentIdentity, AppError> {
    document_resolve_impl(state.ctx(), m2.backend()?, doc_id, rev).await
}

#[tauri::command]
pub async fn annotations_list(
    m2: State<'_, M2State>,
    doc_key: String,
) -> Result<Vec<Annotation>, AppError> {
    annotations_list_impl(m2.backend()?, doc_key).await
}

#[tauri::command]
pub async fn annotations_put(
    m2: State<'_, M2State>,
    doc_key: String,
    annotation: serde_json::Value,
) -> Result<Annotation, AppError> {
    annotations_put_impl(m2.backend()?, doc_key, annotation).await
}

#[tauri::command]
pub async fn annotations_delete(
    m2: State<'_, M2State>,
    doc_key: String,
    id: String,
) -> Result<DeleteResult, AppError> {
    annotations_delete_impl(m2.backend()?, doc_key, id).await
}

#[tauri::command]
pub async fn annotations_restore(
    m2: State<'_, M2State>,
    doc_key: String,
    id: String,
) -> Result<Annotation, AppError> {
    annotations_restore_impl(m2.backend()?, doc_key, id).await
}

#[tauri::command]
pub async fn annotations_export_markdown(
    m2: State<'_, M2State>,
    doc_key: String,
    ids: Option<Vec<String>>,
    target_path: String,
    filtered: Option<bool>,
    overwrite_existing: Option<bool>,
) -> Result<ExportResult, AppError> {
    annotations_export_markdown_impl(
        m2.backend()?,
        doc_key,
        ids,
        target_path,
        filtered,
        overwrite_existing,
    )
    .await
}

#[tauri::command]
pub async fn bookmarks_list(m2: State<'_, M2State>, doc_key: String) -> Result<Vec<Bookmark>, AppError> {
    bookmarks_list_impl(m2.backend()?, doc_key).await
}

#[tauri::command]
pub async fn bookmarks_put(
    m2: State<'_, M2State>,
    doc_key: String,
    bookmark: serde_json::Value,
) -> Result<Bookmark, AppError> {
    bookmarks_put_impl(m2.backend()?, doc_key, bookmark).await
}

#[tauri::command]
pub async fn bookmarks_delete(
    m2: State<'_, M2State>,
    doc_key: String,
    id: String,
) -> Result<DeleteResult, AppError> {
    bookmarks_delete_impl(m2.backend()?, doc_key, id).await
}

#[tauri::command]
pub async fn reading_progress_get(
    m2: State<'_, M2State>,
    doc_key: String,
) -> Result<Option<ReadingProgress>, AppError> {
    reading_progress_get_impl(m2.backend()?, doc_key).await
}

#[tauri::command]
pub async fn reading_progress_put(
    m2: State<'_, M2State>,
    doc_key: String,
    locator: serde_json::Value,
    progress: Option<f64>,
    zoom: Option<f64>,
) -> Result<ReadingProgress, AppError> {
    reading_progress_put_impl(m2.backend()?, doc_key, locator, progress, zoom).await
}