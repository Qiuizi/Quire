//! M2-T2 命令：库内全文检索 / 最近文档 / 索引状态与重建 / 文档内检索。
//!
//! 契约来源：`docs/m2/quire-m2-backend-plan.md` 第 6 节 / `docs/m2/quire-m2-backend-prompts.md` 第 0.5 节。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use quire_core::{AppError, DocumentKind};
use quire_pdf::engine::{PageTextLayer, TextSource};
use quire_store::index_db::{
    clear_index, index_counts, load_chunks_by_ids, query_chunk_ids, ChunkRow,
};
use quire_store::query_router::{route_query, QueryClause};
use quire_store::search::{
    find_all_matches, location_label, parse_locator, snippet_around, validate_scope,
    DocumentHit, DocumentSearchHit, DocumentSearchResult, FulltextHit, IndexStatus,
    LibrarySearchResult,
};
use quire_store::text_source::text_anchor_from_offsets;
use quire_store::{identity, Anchor};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::m2_index;
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildResult {
    pub queued: bool,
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

fn doc_hit(doc: &identity::DocumentRow) -> DocumentHit {
    DocumentHit {
        doc_key: doc.doc_key.clone(),
        path: doc.canonical_path.clone(),
        title: doc
            .title
            .clone()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| identity::title_from_path(&doc.canonical_path)),
        kind: doc.kind.clone(),
        last_opened_at: Some(doc.last_opened_at.clone()),
        missing: doc.missing,
    }
}

/// 文档名 / 路径匹配（大小写不敏感），按最近打开排序，最多 `limit` 条。
fn search_document_meta(
    library: &quire_store::LibraryDb,
    query: &str,
    limit: usize,
) -> Result<(Vec<DocumentHit>, bool), AppError> {
    let docs = library.with_conn(|conn| identity::list_documents(conn))?;
    let needle = query.trim().to_lowercase();
    let mut hits = Vec::new();
    let mut truncated = false;
    for doc in docs {
        let title = doc
            .title
            .clone()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| identity::title_from_path(&doc.canonical_path));
        let file_name = identity::file_name_from_path(&doc.canonical_path);
        let matched = title.to_lowercase().contains(&needle)
            || file_name.to_lowercase().contains(&needle)
            || doc.canonical_path.to_lowercase().contains(&needle);
        if !matched {
            continue;
        }
        if hits.len() >= limit {
            truncated = true;
            break;
        }
        hits.push(doc_hit(&doc));
    }
    Ok((hits, truncated))
}

/// 在 chunk 正文中定位命中（char 偏移）。
fn locate_in_chunk(
    body: &str,
    query: &str,
    clauses: &[QueryClause],
    case_sensitive: bool,
    whole_word: bool,
) -> Option<(usize, usize)> {
    if case_sensitive {
        // 大小写敏感：只认原始大小写的完整查询串。
        return find_all_matches(body, query, true, whole_word)
            .into_iter()
            .next();
    }
    if let Some(hit) = find_all_matches(body, query, false, whole_word)
        .into_iter()
        .next()
    {
        return Some(hit);
    }
    // 混合查询的词项可能不相邻：退而取任一子句的命中。
    for clause in clauses {
        if let Some(hit) = find_all_matches(body, &clause.needle, false, whole_word)
            .into_iter()
            .next()
        {
            return Some(hit);
        }
    }
    None
}

fn fulltext_search(
    m2: &Arc<M2Backend>,
    query: &str,
    clauses: &[QueryClause],
    case_sensitive: bool,
    whole_word: bool,
    limit: usize,
    cancelled: &std::sync::atomic::AtomicBool,
) -> Result<(Vec<FulltextHit>, bool, bool), AppError> {
    if cancelled.load(Ordering::SeqCst) {
        return Ok((Vec::new(), false, true));
    }
    let ids = m2
        .index
        .with_conn(|conn| query_chunk_ids(conn, clauses))?;
    if cancelled.load(Ordering::SeqCst) {
        return Ok((Vec::new(), false, true));
    }
    if ids.is_empty() {
        return Ok((Vec::new(), false, false));
    }
    let chunks: Vec<ChunkRow> = m2
        .index
        .with_conn(|conn| load_chunks_by_ids(conn, &ids))?;
    let docs: HashMap<String, identity::DocumentRow> = m2
        .library
        .with_conn(|conn| identity::list_documents(conn))?
        .into_iter()
        .map(|d| (d.doc_key.clone(), d))
        .collect();

    let mut hits = Vec::new();
    let mut truncated = false;
    for chunk in chunks {
        if cancelled.load(Ordering::SeqCst) {
            return Ok((Vec::new(), false, true));
        }
        let Some(doc) = docs.get(&chunk.doc_key) else {
            continue;
        };
        let Some((start, end)) = locate_in_chunk(
            &chunk.body,
            query,
            clauses,
            case_sensitive,
            whole_word,
        ) else {
            continue;
        };
        if hits.len() >= limit {
            truncated = true;
            break;
        }
        let chars: Vec<char> = chunk.body.chars().collect();
        let (snippet, match_start, match_length) = snippet_around(&chars, start, end, 30);
        let locator = parse_locator(&chunk.locator_json);
        hits.push(FulltextHit {
            doc_key: doc.doc_key.clone(),
            path: doc.canonical_path.clone(),
            title: doc
                .title
                .clone()
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| identity::title_from_path(&doc.canonical_path)),
            kind: doc.kind.clone(),
            snippet,
            match_start,
            match_length,
            location_label: location_label(&chunk.unit_kind, chunk.unit_index, locator.as_ref()),
            locator,
        });
    }
    Ok((hits, truncated, false))
}

/* ------------------------------ library_* impl ------------------------------ */

pub async fn library_search_impl(
    m2: Arc<M2Backend>,
    query: String,
    scope: Option<String>,
    limit: Option<u32>,
    request_id: String,
) -> Result<LibrarySearchResult, AppError> {
    blocking(move || {
        let scope = scope.unwrap_or_else(|| "all".to_string());
        validate_scope(&scope)?;
        let trimmed = query.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::invalid_argument("搜索词不能为空"));
        }
        let cancelled = m2.cancels.register(&request_id);
        let result = (|| -> Result<LibrarySearchResult, AppError> {
            let mut documents = Vec::new();
            let mut docs_truncated = false;
            if scope != "fulltext" {
                let doc_limit = limit.map(|l| l.clamp(1, 50) as usize).unwrap_or(6);
                let (hits, truncated) = search_document_meta(&m2.library, &trimmed, doc_limit)?;
                documents = hits;
                docs_truncated = truncated;
            }
            if cancelled.load(Ordering::SeqCst) {
                return Ok(LibrarySearchResult {
                    request_id: request_id.clone(),
                    documents: Vec::new(),
                    fulltext: Vec::new(),
                    index_state: "ready".into(),
                    truncated: false,
                    cancelled: true,
                });
            }

            let mut fulltext = Vec::new();
            let mut ft_truncated = false;
            let mut cancelled_out = false;
            let counts = m2.index.with_conn(|conn| index_counts(conn))?;
            let busy = m2.queue.is_busy();
            let index_state = if counts.total == 0 && !busy {
                "empty".to_string()
            } else if busy {
                "building".to_string()
            } else {
                "ready".to_string()
            };

            if scope != "documents" && counts.total > 0 {
                let clauses = route_query(&trimmed)?;
                let ft_limit = limit.map(|l| l.clamp(1, 100) as usize).unwrap_or(20);
                let (hits, truncated, cancelled_flag) = fulltext_search(
                    &m2,
                    &trimmed,
                    &clauses,
                    false,
                    false,
                    ft_limit,
                    &cancelled,
                )?;
                if cancelled_flag {
                    cancelled_out = true;
                } else {
                    fulltext = hits;
                    ft_truncated = truncated;
                }
            }
            Ok(LibrarySearchResult {
                request_id: request_id.clone(),
                documents: if cancelled_out { Vec::new() } else { documents },
                fulltext: if cancelled_out { Vec::new() } else { fulltext },
                index_state,
                truncated: docs_truncated || ft_truncated,
                cancelled: cancelled_out,
            })
        })();
        m2.cancels.remove(&request_id);
        result
    })
    .await
}

pub async fn library_search_cancel_impl(m2: Arc<M2Backend>, request_id: String) -> Result<bool, AppError> {
    blocking(move || Ok(m2.cancels.cancel(&request_id))).await
}

pub async fn library_index_status_impl(m2: Arc<M2Backend>) -> Result<IndexStatus, AppError> {
    blocking(move || {
        let counts = m2.index.with_conn(|conn| index_counts(conn))?;
        let stats = m2.queue.stats();
        let pending = stats.pending + if stats.running { 1 } else { 0 };
        let state = if counts.total == 0 && pending == 0 {
            "empty"
        } else if pending > 0 {
            "building"
        } else {
            "ready"
        };
        Ok(IndexStatus {
            state: state.to_string(),
            indexed_docs: counts.indexed,
            pending_docs: pending,
            failed_docs: counts.failed,
            skipped_docs: counts.skipped,
        })
    })
    .await
}

pub async fn library_index_rebuild_impl(m2: Arc<M2Backend>) -> Result<RebuildResult, AppError> {
    blocking(move || {
        m2.queue.clear_pending();
        m2.index.with_conn(|conn| clear_index(conn))?;
        m2_index::enqueue_all_pending(&m2.queue, &m2.library, &m2.index, None);
        Ok(RebuildResult { queued: true })
    })
    .await
}

pub async fn library_recent_impl(
    m2: Arc<M2Backend>,
    limit: Option<u32>,
) -> Result<Vec<DocumentHit>, AppError> {
    blocking(move || {
        let limit = limit.unwrap_or(20).clamp(1, 100);
        let docs = m2
            .library
            .with_conn(|conn| identity::recent_documents(conn, limit))?;
        Ok(docs.iter().map(doc_hit).collect())
    })
    .await
}

/* ------------------------------ document_search ------------------------------ */

fn clamp01(v: f32) -> f64 {
    (v as f64).clamp(0.0, 1.0)
}

/// 把 Office 文本单元锚点细化到具体命中区间：DOCX / PPTX 写入 charStart / charEnd，
/// XLSX 保持行范围（A1:B1 形式）不变；随后反序列化为强类型 `Anchor`。
fn office_hit_locator(
    unit_locator: &serde_json::Value,
    start: usize,
    end: usize,
) -> Option<Anchor> {
    let mut loc = unit_locator.clone();
    if let Some(obj) = loc.as_object_mut() {
        let kind = obj.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        if kind == "docx" || kind == "pptx" {
            obj.insert("charStart".into(), serde_json::json!(start as u32));
            obj.insert("charEnd".into(), serde_json::json!(end as u32));
        }
    }
    serde_json::from_value::<Anchor>(loc).ok()
}

/// 把命中范围映射到 PDF 页面坐标（归一化 0..1，原点左上）；span 文本对不上时返回空。
fn pdf_rects_for_range(
    layer: &PageTextLayer,
    page_w: f32,
    page_h: f32,
    start: usize,
    end: usize,
) -> Vec<[f64; 4]> {
    if page_w <= 0.0 || page_h <= 0.0 {
        return Vec::new();
    }
    let chars: Vec<char> = layer.plain_text.chars().collect();
    let mut cursor = 0usize;
    let mut rects = Vec::new();
    for span in &layer.spans {
        let span_chars: Vec<char> = span.text.chars().collect();
        if span_chars.is_empty() || cursor >= chars.len() {
            continue;
        }
        let max_probe = (cursor + 4).min(chars.len().saturating_sub(span_chars.len()));
        let mut found = None;
        for probe in cursor..=max_probe {
            if chars[probe..probe + span_chars.len()] == span_chars[..] {
                found = Some(probe);
                break;
            }
        }
        let Some(s_start) = found else {
            continue;
        };
        let s_end = s_start + span_chars.len();
        cursor = s_end;
        if s_end <= start || s_start >= end {
            continue;
        }
        let x = clamp01(span.bbox.x / page_w);
        let y = clamp01(span.bbox.y / page_h);
        let w = clamp01(span.bbox.w / page_w).min(1.0 - x);
        let h = clamp01(span.bbox.h / page_h).min(1.0 - y);
        if w > 0.0 && h > 0.0 {
            rects.push([x, y, w, h]);
        }
    }
    rects
}

pub async fn document_search_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    query: String,
    case_sensitive: Option<bool>,
    whole_word: Option<bool>,
    limit: Option<u32>,
) -> Result<DocumentSearchResult, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let trimmed = query.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::invalid_argument("搜索词不能为空"));
        }
        let cs = case_sensitive.unwrap_or(false);
        let ww = whole_word.unwrap_or(false);
        let limit = limit.unwrap_or(200).clamp(1, 1000) as usize;

        let mut hits: Vec<DocumentSearchHit> = Vec::new();
        let mut truncated = false;
        let mut page_only_pages: Vec<u32> = Vec::new();

        match snap.kind {
            DocumentKind::Markdown | DocumentKind::Text => {
                let text = quire_core::decode_text(&snap.bytes).text;
                let chars: Vec<char> = text.chars().collect();
                let total = chars.len().max(1);
                let all = find_all_matches(&text, &trimmed, cs, ww);
                for (idx, (start, end)) in all.iter().copied().enumerate() {
                    if hits.len() >= limit {
                        truncated = true;
                        break;
                    }
                    let (snippet, match_start, match_length) =
                        snippet_around(&chars, start, end, 30);
                    let locator = text_anchor_from_offsets(&text, start, end);
                    hits.push(DocumentSearchHit {
                        locator: Some(locator),
                        page_only: false,
                        snippet,
                        match_start,
                        match_length,
                        ratio: (start as f64 / total as f64).clamp(0.0, 1.0),
                    });
                    let _ = idx;
                }
            }
            DocumentKind::Pdf => {
                let handle = ctx.pdf_handle_for_snapshot(&snap)?;
                let pages = handle.info.pages.clone();
                let mut global_total = 0usize;
                let mut page_texts: Vec<(u32, PageTextLayer)> = Vec::new();
                for p in 0..handle.info.page_count {
                    let layer = handle.doc.page_text(p)?;
                    global_total += layer.plain_text.chars().count();
                    page_texts.push((p, layer));
                }
                let total = global_total.max(1);
                let mut offset = 0usize;
                let mut seen_page_only: HashSet<u32> = HashSet::new();
                'pages: for (p, layer) in &page_texts {
                    let chars: Vec<char> = layer.plain_text.chars().collect();
                    let all = find_all_matches(&layer.plain_text, &trimmed, cs, ww);
                    let page_only = matches!(layer.source, TextSource::LopdfFallback)
                        || layer.spans.is_empty();
                    for (start, end) in all {
                        if hits.len() >= limit {
                            truncated = true;
                            break 'pages;
                        }
                        let (snippet, match_start, match_length) =
                            snippet_around(&chars, start, end, 30);
                        let page_no = p + 1;
                        let rects = if page_only {
                            seen_page_only.insert(page_no);
                            Vec::new()
                        } else if let Some(size) = pages.get(*p as usize) {
                            pdf_rects_for_range(layer, size.width_pt, size.height_pt, start, end)
                        } else {
                            Vec::new()
                        };
                        let locator = Anchor::Pdf {
                            page: page_no,
                            rects,
                            text_start: Some(start as u32),
                            text_end: Some(end as u32),
                            rotation: Some(0),
                        };
                        hits.push(DocumentSearchHit {
                            locator: Some(locator),
                            page_only,
                            snippet,
                            match_start,
                            match_length,
                            ratio: ((offset + start) as f64 / total as f64).clamp(0.0, 1.0),
                        });
                    }
                    if page_only && seen_page_only.contains(&(p + 1)) {
                        page_only_pages.push(p + 1);
                    }
                    offset += chars.len();
                }
            }
            // Office 文档：基于 quire-office-meta 抽取的文本单元做文档内检索，
// 命中 locator 为对应 Office 锚点（charStart/charEnd 落到具体命中区间）。
            DocumentKind::Docx | DocumentKind::Pptx | DocumentKind::Xlsx => {
                let kind = match snap.kind {
                    DocumentKind::Docx => "docx",
                    DocumentKind::Pptx => "pptx",
                    _ => "xlsx",
                };
                let (units, _truncated) = quire_office_meta::extract_office_text_with_truncation(
                    &snap.bytes,
                    kind,
                    &quire_office_meta::OfficeLimits::default(),
                )?;
                let total = units
                    .iter()
                    .map(|u| u.body.chars().count())
                    .sum::<usize>()
                    .max(1);
                let mut offset = 0usize;
                'units: for u in &units {
                    let chars: Vec<char> = u.body.chars().collect();
                    let all = find_all_matches(&u.body, &trimmed, cs, ww);
                    for (start, end) in all {
                        if hits.len() >= limit {
                            truncated = true;
                            break 'units;
                        }
                        let (snippet, match_start, match_length) =
                            snippet_around(&chars, start, end, 30);
                        hits.push(DocumentSearchHit {
                            locator: office_hit_locator(&u.locator, start, end),
                            page_only: false,
                            snippet,
                            match_start,
                            match_length,
                            ratio: ((offset + start) as f64 / total as f64).clamp(0.0, 1.0),
                        });
                    }
                    offset += chars.len();
                }
            }
            _ => {}
        }

        page_only_pages.sort_unstable();
        page_only_pages.dedup();
        Ok(DocumentSearchResult {
            hits,
            truncated,
            page_only_pages,
        })
    })
    .await
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn library_search(
    m2: State<'_, M2State>,
    query: String,
    scope: Option<String>,
    limit: Option<u32>,
    request_id: String,
) -> Result<LibrarySearchResult, AppError> {
    library_search_impl(m2.backend()?, query, scope, limit, request_id).await
}

#[tauri::command]
pub async fn library_search_cancel(m2: State<'_, M2State>, request_id: String) -> Result<bool, AppError> {
    library_search_cancel_impl(m2.backend()?, request_id).await
}

#[tauri::command]
pub async fn library_index_status(m2: State<'_, M2State>) -> Result<IndexStatus, AppError> {
    library_index_status_impl(m2.backend()?).await
}

#[tauri::command]
pub async fn library_index_rebuild(m2: State<'_, M2State>) -> Result<RebuildResult, AppError> {
    library_index_rebuild_impl(m2.backend()?).await
}

#[tauri::command]
pub async fn library_recent(
    m2: State<'_, M2State>,
    limit: Option<u32>,
) -> Result<Vec<DocumentHit>, AppError> {
    library_recent_impl(m2.backend()?, limit).await
}

#[tauri::command]
pub async fn document_search(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    query: String,
    case_sensitive: Option<bool>,
    whole_word: Option<bool>,
    limit: Option<u32>,
) -> Result<DocumentSearchResult, AppError> {
    document_search_impl(
        state.ctx(),
        doc_id,
        rev,
        query,
        case_sensitive,
        whole_word,
        limit,
    )
    .await
}