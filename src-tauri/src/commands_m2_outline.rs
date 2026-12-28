//! M2-T3 统一文档大纲命令：`get_document_outline(doc_id, rev)`。
//!
//! - PDF：转调 M1 `get_pdf_outline_impl`，标题层级 / 页码与 M1 完全一致，locator 映射为 PDF 锚点（1 基页码）。
//! - Markdown：按 M1 前端 `renderMarkdown` 相同规则提取标题（跳过代码围栏，忽略行内标记），locator 为 Text 锚点。
//! - TXT：返回空 `items`。
//! - DOCX / PPTX / XLSX：走 `quire-office-meta` 只读抽取器；结果按 (blake3, extractor_version) 做有界内存 LRU 缓存。

use std::collections::VecDeque;
use std::panic::AssertUnwindSafe;
use std::sync::{Mutex, OnceLock};

use quire_core::{AppError, DocumentKind};
use quire_office_meta::outline::build_outline_tree;
use quire_office_meta::{
    extract_outline, DocumentOutline, OfficeLimits, OutlineItem as MetaOutlineItem,
};
use quire_store::{fingerprint_hex, Anchor};
use tauri::State;

use crate::commands_v2::get_pdf_outline_impl;
use crate::state::{AppCtx, AppState};

const OUTLINE_CACHE_CAP: usize = 32;
const MAX_MARKDOWN_OUTLINE: usize = 500;

fn cache() -> &'static Mutex<VecDeque<(String, DocumentOutline)>> {
    static CACHE: OnceLock<Mutex<VecDeque<(String, DocumentOutline)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn cache_get(key: &str) -> Option<DocumentOutline> {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    let pos = guard.iter().position(|(k, _)| k == key)?;
    let entry = guard.remove(pos)?;
    let value = entry.1.clone();
    guard.push_back(entry);
    Some(value)
}

fn cache_put(key: String, value: DocumentOutline) {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pos) = guard.iter().position(|(k, _)| *k == key) {
        guard.remove(pos);
    }
    guard.push_back((key, value));
    while guard.len() > OUTLINE_CACHE_CAP {
        guard.pop_front();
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

/* ------------------------------ PDF ------------------------------ */

fn convert_pdf_items(items: Vec<quire_pdf::engine::OutlineItem>, depth: u8) -> Vec<MetaOutlineItem> {
    let level = depth.clamp(1, 6);
    items
        .into_iter()
        .map(|item| {
            // M1 PDF 大纲 page 为 0 基；M2 Anchor::Pdf.page 为 1 基。
            let locator = match item.page {
                Some(page) => serde_json::to_value(Anchor::Pdf {
                    page: page + 1,
                    rects: Vec::new(),
                    text_start: None,
                    text_end: None,
                    rotation: Some(0),
                })
                .unwrap_or(serde_json::Value::Null),
                None => serde_json::Value::Null,
            };
            MetaOutlineItem {
                level,
                title: item.title,
                locator,
                children: convert_pdf_items(item.children, depth.saturating_add(1)),
            }
        })
        .collect()
}

/* ------------------------------ Markdown ------------------------------ */

fn is_code_fence(line: &str) -> bool {
    // 等价于 M1 `renderMarkdown` 的 `/^\s*```\s*([\w+-]*)\s*$/`（行尾空白已由 trim 吸收）。
    let trimmed = line.trim();
    let Some(rest) = trimmed.strip_prefix("```") else {
        return false;
    };
    rest.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '+' || c == '-')
}

/// 解析 Markdown 标题行：等价于 M1 `renderMarkdown` 的 `/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/`。
fn parse_md_heading(line: &str) -> Option<(u8, String)> {
    let trimmed = line.trim_start_matches(|c| c == ' ' || c == '\t');
    let skipped = line.chars().count() - trimmed.chars().count();
    if skipped > 3 {
        return None;
    }
    let hashes = trimmed.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after_hashes: String = trimmed.chars().skip(hashes).collect();
    let first = after_hashes.chars().next()?;
    if !(first == ' ' || first == '\t') {
        return None;
    }
    let mut raw = after_hashes.trim().to_string();
    while raw.ends_with('#') {
        raw.pop();
    }
    let raw = raw.trim_end();
    let title: String = raw
        .chars()
        .filter(|c| !matches!(c, '*' | '_' | '`' | '~'))
        .collect();
    Some((hashes as u8, title.trim().to_string()))
}

fn markdown_outline_items(text: &str) -> (Vec<MetaOutlineItem>, bool) {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut flat: Vec<(u8, MetaOutlineItem)> = Vec::new();
    let mut truncated = false;
    let mut in_fence = false;
    let mut char_offset = 0usize;
    let mut heading_counter = 0usize;

    for (idx, line) in normalized.split_inclusive('\n').enumerate() {
        let line_chars = line.chars().count();
        let stripped = line.trim_end_matches(['\n', '\r']);
        if is_code_fence(stripped) {
            in_fence = !in_fence;
            char_offset += line_chars;
            continue;
        }
        if !in_fence {
            if let Some((level, title)) = parse_md_heading(stripped) {
                heading_counter += 1;
                if flat.len() >= MAX_MARKDOWN_OUTLINE {
                    truncated = true;
                } else {
                    let title = if title.is_empty() {
                        format!("标题 {heading_counter}")
                    } else {
                        title
                    };
                    let line_start = (idx + 1) as u32;
                    let end_char = char_offset + stripped.chars().count();
                    let locator = serde_json::to_value(Anchor::Text {
                        line_start,
                        col_start: 1,
                        line_end: line_start,
                        col_end: 1,
                        char_start: Some(char_offset as u32),
                        char_end: Some(end_char as u32),
                        basis: "source".into(),
                    })
                    .unwrap_or(serde_json::Value::Null);
                    flat.push((
                        level,
                        MetaOutlineItem {
                            level,
                            title,
                            locator,
                            children: Vec::new(),
                        },
                    ));
                }
            }
        }
        char_offset += line_chars;
    }

    (build_outline_tree(flat), truncated)
}

/* ------------------------------ EPUB ------------------------------ */

fn convert_epub_nav(
    entries: &[quire_office_meta::epub::EpubNavEntry],
    book: &quire_office_meta::epub::EpubBook,
    depth: u8,
    max_items: usize,
    count: &mut usize,
    truncated: &mut bool,
) -> Vec<MetaOutlineItem> {
    let mut out = Vec::new();
    for entry in entries {
        if entry.spine_index.is_none() && entry.children.is_empty() {
            continue;
        }
        if *count >= max_items {
            *truncated = true;
            break;
        }
        *count += 1;
        let locator = match entry.spine_index {
            Some(spine_index) => {
                let href = entry
                    .href
                    .clone()
                    .or_else(|| {
                        book.spine
                            .get(spine_index as usize)
                            .map(|s| s.href.clone())
                    })
                    .unwrap_or_default();
                if href.is_empty() {
                    serde_json::Value::Null
                } else {
                    serde_json::to_value(Anchor::Epub {
                        spine_index,
                        href,
                        char_start: Some(0),
                        char_end: Some(0),
                        element_path: None,
                    })
                    .unwrap_or(serde_json::Value::Null)
                }
            }
            None => serde_json::Value::Null,
        };
        let title = if entry.title.trim().is_empty() {
            entry
                .spine_index
                .and_then(|idx| book.spine.get(idx as usize))
                .and_then(|s| s.title.clone())
                .unwrap_or_else(|| "未命名章节".to_string())
        } else {
            entry.title.clone()
        };
        let children = convert_epub_nav(
            &entry.children,
            book,
            depth.saturating_add(1),
            max_items,
            count,
            truncated,
        );
        out.push(MetaOutlineItem {
            level: depth.clamp(1, 6),
            title,
            locator,
            children,
        });
    }
    out
}

/* ------------------------------ Office ------------------------------ */

fn office_kind_str(kind: DocumentKind) -> Option<&'static str> {
    match kind {
        DocumentKind::Docx => Some("docx"),
        DocumentKind::Pptx => Some("pptx"),
        DocumentKind::Xlsx => Some("xlsx"),
        _ => None,
    }
}

fn office_outline_cached(bytes: &[u8], kind: &str) -> Result<DocumentOutline, AppError> {
    let key = format!(
        "{}:{}",
        fingerprint_hex(bytes),
        quire_office_meta::EXTRACTOR_VERSION
    );
    if let Some(hit) = cache_get(&key) {
        return Ok(hit);
    }
    let limits = OfficeLimits::default();
    let result = match std::panic::catch_unwind(AssertUnwindSafe(|| extract_outline(bytes, kind, &limits))) {
        Ok(r) => r,
        Err(_) => Err(AppError::parse_panic()),
    }?;
    cache_put(key, result.clone());
    Ok(result)
}

/* ------------------------------ impl ------------------------------ */

pub async fn get_document_outline_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentOutline, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    match snap.kind {
        DocumentKind::Pdf => {
            let outline = get_pdf_outline_impl(ctx, doc_id, rev).await?;
            Ok(DocumentOutline {
                kind: "pdf".into(),
                items: convert_pdf_items(outline.items, 1),
                slides: None,
                sheets: None,
                truncated: false,
            })
        }
        DocumentKind::Markdown | DocumentKind::Text => {
            blocking(move || {
                let snap = ctx.snapshot(doc_id, rev)?;
                if snap.kind == DocumentKind::Markdown {
                    let text = quire_core::decode_text(&snap.bytes).text;
                    let (items, truncated) = markdown_outline_items(&text);
                    Ok(DocumentOutline {
                        kind: "markdown".into(),
                        items,
                        slides: None,
                        sheets: None,
                        truncated,
                    })
                } else {
                    Ok(DocumentOutline {
                        kind: "text".into(),
                        items: Vec::new(),
                        slides: None,
                        sheets: None,
                        truncated: false,
                    })
                }
            })
            .await
        }
        DocumentKind::Epub => {
            blocking(move || {
                let snap = ctx.snapshot(doc_id, rev)?;
                let limits = OfficeLimits::default();
                let book = quire_office_meta::epub::parse_epub(&snap.bytes, &limits)?;
                let nav = quire_office_meta::epub::filter_nav_entries(&book.nav);
                let mut count = 0usize;
                let mut truncated = false;
                let items = convert_epub_nav(
                    &nav,
                    &book,
                    1,
                    limits.max_outline_items as usize,
                    &mut count,
                    &mut truncated,
                );
                Ok(DocumentOutline {
                    kind: "epub".into(),
                    items,
                    slides: None,
                    sheets: None,
                    truncated,
                })
            })
            .await
        }
        other => {
            if let Some(kind_str) = office_kind_str(other) {
                blocking(move || {
                    let snap = ctx.snapshot(doc_id, rev)?;
                    office_outline_cached(&snap.bytes, kind_str)
                })
                .await
            } else {
                Ok(DocumentOutline {
                    kind: other.id().to_string(),
                    items: Vec::new(),
                    slides: None,
                    sheets: None,
                    truncated: false,
                })
            }
        }
    }
}

/* ------------------------------ Tauri 命令入口 ------------------------------ */

#[tauri::command]
pub async fn get_document_outline(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<DocumentOutline, AppError> {
    get_document_outline_impl(state.ctx(), doc_id, rev).await
}