//! M3-T1 书库增强：收藏、标签、筛选游标分页、导入预览、分屏布局与伴读笔记。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use quire_core::{schema_kind_for_path, AppError};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::anchor::Anchor;
use crate::atomic_file::atomic_write;
use crate::db::db_err;
use crate::identity::{self, DocumentRow, ResolveInput};
use crate::LibraryDb;

pub const TAG_COLORS: [&str; 6] = ["amber", "mist", "sage", "lotus", "slate", "mauve"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTag {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
    pub sort_order: i64,
    pub doc_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub doc_key: String,
    pub path: String,
    pub title: String,
    pub kind: String,
    pub starred: bool,
    pub starred_at: Option<String>,
    pub tags: Vec<LibraryTag>,
    pub last_opened_at: Option<String>,
    pub missing: bool,
}

impl LibraryItem {
    fn from_doc(doc: DocumentRow, tags: Vec<LibraryTag>) -> Self {
        let title = effective_title(&doc);
        Self {
            doc_key: doc.doc_key,
            path: doc.canonical_path,
            title,
            kind: doc.kind,
            starred: doc.starred,
            starred_at: doc.starred_at,
            tags,
            last_opened_at: Some(doc.last_opened_at),
            missing: doc.missing,
        }
    }
}

fn effective_title(doc: &DocumentRow) -> String {
    doc.title
        .clone()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| identity::title_from_path(&doc.canonical_path))
}

/* ------------------------------ 游标与列表 ------------------------------ */

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    let bytes = s.as_bytes();
    let val = |b: u8| -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    };
    for pair in bytes.chunks(2) {
        out.push((val(pair[0])? << 4) | val(pair[1])?);
    }
    Some(out)
}

fn encode_cursor(v: &serde_json::Value) -> String {
    hex_encode(v.to_string().as_bytes())
}

fn decode_cursor(raw: &str) -> Result<serde_json::Value, AppError> {
    let bytes = hex_decode(raw.trim())
        .ok_or_else(|| AppError::invalid_argument("分页游标格式无效"))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| AppError::invalid_argument("分页游标编码无效"))?;
    serde_json::from_str(&text)
        .map_err(|_| AppError::invalid_argument("分页游标内容无效"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListQuery {
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default)]
    pub sort: Option<String>,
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
pub struct LibraryListPage {
    pub items: Vec<LibraryItem>,
    pub next_cursor: Option<String>,
}

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '%' | '_' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

pub fn tags_for_doc(conn: &Connection, doc_key: &str) -> Result<Vec<LibraryTag>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT t.id, t.name, t.color, t.sort_order,
                    (SELECT COUNT(*) FROM doc_tags dt2 WHERE dt2.tag_id = t.id)
             FROM library_tags t
             JOIN doc_tags dt ON dt.tag_id = t.id
             WHERE dt.doc_key = ?1
             ORDER BY t.sort_order ASC, t.id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![doc_key], |row| {
            Ok(LibraryTag {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                sort_order: row.get(3)?,
                doc_count: row.get::<_, i64>(4)? as u64,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

pub fn library_item_by_doc_key(conn: &Connection, doc_key: &str) -> Result<LibraryItem, AppError> {
    let doc = identity::get_document(conn, doc_key)?;
    let tags = tags_for_doc(conn, doc_key)?;
    Ok(LibraryItem::from_doc(doc, tags))
}

pub fn library_list(
    conn: &Connection,
    q: &LibraryListQuery,
) -> Result<LibraryListPage, AppError> {
    let limit = q.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(AppError::invalid_argument("limit 必须在 1..=200 之间"));
    }
    let sort = q.sort.as_deref().unwrap_or("lastOpened");
    if !matches!(sort, "lastOpened" | "title" | "starredAt") {
        return Err(AppError::invalid_argument(format!(
            "不支持的排序方式：{sort}"
        )));
    }
    let tag_match = q.tag_match.as_deref().unwrap_or("any");
    if !matches!(tag_match, "any" | "all") {
        return Err(AppError::invalid_argument(format!(
            "不支持的标签匹配方式：{tag_match}"
        )));
    }

    let mut joins = String::new();
    let mut wheres: Vec<String> = vec!["1=1".into()];
    let mut values: Vec<SqlValue> = Vec::new();

    if let Some(starred) = q.starred {
        wheres.push("d.starred = ?".into());
        values.push(SqlValue::Integer(if starred { 1 } else { 0 }));
    }

    let tag_ids: Vec<i64> = q
        .tag_ids
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if !tag_ids.is_empty() {
        let placeholders = vec!["?"; tag_ids.len()].join(",");
        if tag_match == "all" {
            joins.push_str(&format!(
                " JOIN (SELECT doc_key FROM doc_tags WHERE tag_id IN ({placeholders}) GROUP BY doc_key HAVING COUNT(DISTINCT tag_id) = {}) tf ON tf.doc_key = d.doc_key",
                tag_ids.len()
            ));
        } else {
            wheres.push(format!(
                "d.doc_key IN (SELECT doc_key FROM doc_tags WHERE tag_id IN ({placeholders}))"
            ));
        }
        for id in &tag_ids {
            values.push(SqlValue::Integer(*id));
        }
    }

    if !q.kinds.is_empty() {
        let mapped: Vec<String> = q
            .kinds
            .iter()
            .map(|k| identity::schema_kind_from_id(k).to_string())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let placeholders = vec!["?"; mapped.len()].join(",");
        wheres.push(format!("d.kind IN ({placeholders})"));
        for k in mapped {
            values.push(SqlValue::Text(k));
        }
    }

    if let Some(query) = q.query.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let needle = format!("%{}%", escape_like(&query.to_lowercase()));
        wheres.push(
            "(LOWER(COALESCE(NULLIF(d.title,''), d.canonical_path)) LIKE ? ESCAPE '\\' OR LOWER(d.canonical_path) LIKE ? ESCAPE '\\')"
                .into(),
        );
        values.push(SqlValue::Text(needle.clone()));
        values.push(SqlValue::Text(needle));
    }

    let cursor = match q.cursor.as_deref().filter(|c| !c.trim().is_empty()) {
        Some(c) => Some(decode_cursor(c)?),
        None => None,
    };

    let select_extra = match sort {
        "title" => ", COALESCE(NULLIF(d.title,''), d.canonical_path) AS sort_title",
        _ => "",
    };

    let (cursor_where, order_by) = match sort {
        "lastOpened" => {
            let cw = if let Some(c) = &cursor {
                let ts = c
                    .get("lastOpenedAt")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::invalid_argument("分页游标缺少 lastOpenedAt"))?;
                let key = c
                    .get("docKey")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::invalid_argument("分页游标缺少 docKey"))?;
                values.push(SqlValue::Text(ts.to_string()));
                values.push(SqlValue::Text(ts.to_string()));
                values.push(SqlValue::Text(key.to_string()));
                Some("(d.last_opened_at < ? OR (d.last_opened_at = ? AND d.doc_key > ?))")
            } else {
                None
            };
            (cw, "d.last_opened_at DESC, d.doc_key ASC")
        }
        "title" => {
            let cw = if let Some(c) = &cursor {
                let title = c
                    .get("title")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::invalid_argument("分页游标缺少 title"))?;
                let key = c
                    .get("docKey")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::invalid_argument("分页游标缺少 docKey"))?;
                values.push(SqlValue::Text(title.to_string()));
                values.push(SqlValue::Text(title.to_string()));
                values.push(SqlValue::Text(key.to_string()));
                Some("(sort_title COLLATE NOCASE > ? OR (sort_title COLLATE NOCASE = ? AND d.doc_key > ?))")
            } else {
                None
            };
            (cw, "sort_title COLLATE NOCASE ASC, d.doc_key ASC")
        }
        "starredAt" => {
            let cw = if let Some(c) = &cursor {
                let starred_at = c.get("starredAt").and_then(|v| v.as_str()).map(str::to_string);
                let key = c
                    .get("docKey")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::invalid_argument("分页游标缺少 docKey"))?;
                if let Some(ts) = starred_at {
                    values.push(SqlValue::Text(ts.clone()));
                    values.push(SqlValue::Text(ts));
                    values.push(SqlValue::Text(key.to_string()));
                    Some("(d.starred_at IS NULL OR (d.starred_at < ? OR (d.starred_at = ? AND d.doc_key > ?)))")
                } else {
                    values.push(SqlValue::Text(key.to_string()));
                    Some("(d.starred_at IS NULL AND d.doc_key > ?)")
                }
            } else {
                None
            };
            (cw, "(d.starred_at IS NULL) ASC, d.starred_at DESC, d.doc_key ASC")
        }
        _ => unreachable!(),
    };
    if let Some(cw) = cursor_where {
        wheres.push(cw.to_string());
    }

    let sql = format!(
        "SELECT d.doc_key, d.canonical_path, d.blake3_hash, d.size_bytes, d.mtime_ns, d.kind, d.title, d.missing, d.first_seen_at, d.last_opened_at, d.starred, d.starred_at, d.language{select_extra}
         FROM documents d{joins}
         WHERE {where_sql}
         ORDER BY {order_by}
         LIMIT ?",
        where_sql = wheres.join(" AND ")
    );
    values.push(SqlValue::Integer((limit as i64) + 1));

    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values.iter()), |row| {
            Ok(DocumentRow {
                doc_key: row.get(0)?,
                canonical_path: row.get(1)?,
                blake3_hash: row.get(2)?,
                size_bytes: row.get::<_, i64>(3)? as u64,
                mtime_ns: row.get(4)?,
                kind: row.get(5)?,
                title: row.get(6)?,
                missing: row.get::<_, i64>(7)? != 0,
                first_seen_at: row.get(8)?,
                last_opened_at: row.get(9)?,
                starred: row.get::<_, i64>(10)? != 0,
                starred_at: row.get(11)?,
                language: row.get(12)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;

    let has_more = rows.len() > limit as usize;
    let page_rows: Vec<DocumentRow> = rows.into_iter().take(limit as usize).collect();
    let next_cursor = if has_more {
        page_rows.last().map(|last| {
            let v = match sort {
                "lastOpened" => serde_json::json!({
                    "lastOpenedAt": last.last_opened_at,
                    "docKey": last.doc_key,
                }),
                "title" => serde_json::json!({
                    "title": effective_title(last),
                    "docKey": last.doc_key,
                }),
                "starredAt" => serde_json::json!({
                    "starredAt": last.starred_at,
                    "docKey": last.doc_key,
                }),
                _ => unreachable!(),
            };
            encode_cursor(&v)
        })
    } else {
        None
    };

    let mut items = Vec::with_capacity(page_rows.len());
    for doc in page_rows {
        let tags = tags_for_doc(conn, &doc.doc_key)?;
        items.push(LibraryItem::from_doc(doc, tags));
    }
    Ok(LibraryListPage { items, next_cursor })
}

/* ------------------------------ 收藏 ------------------------------ */

pub fn set_starred(
    conn: &Connection,
    doc_key: &str,
    starred: bool,
    now: &str,
) -> Result<LibraryItem, AppError> {
    let doc = identity::get_document(conn, doc_key)?;
    let starred_at = if starred {
        if doc.starred && doc.starred_at.is_some() {
            doc.starred_at.clone()
        } else {
            Some(now.to_string())
        }
    } else {
        None
    };
    conn.execute(
        "UPDATE documents SET starred = ?1, starred_at = ?2 WHERE doc_key = ?3",
        params![if starred { 1 } else { 0 }, starred_at, doc_key],
    )
    .map_err(db_err)?;
    library_item_by_doc_key(conn, doc_key)
}

/* ------------------------------ 标签 ------------------------------ */

pub fn normalize_tag_name(raw: &str) -> Result<(String, String), AppError> {
    let nfkc: String = raw.nfkc().collect();
    let display = nfkc.trim().to_string();
    if display.is_empty() {
        return Err(AppError::invalid_argument("标签名不能为空"));
    }
    if display.chars().count() > 32 {
        return Err(AppError::invalid_argument("标签名不能超过 32 个字符"));
    }
    let norm = display.to_ascii_lowercase();
    Ok((display, norm))
}

fn validate_color(color: Option<&str>) -> Result<Option<String>, AppError> {
    match color {
        None | Some("") => Ok(None),
        Some(c) if TAG_COLORS.contains(&c) => Ok(Some(c.to_string())),
        Some(c) => Err(AppError::invalid_argument(format!(
            "不支持的标签颜色：{c}"
        ))),
    }
}

fn tag_by_id(conn: &Connection, id: i64) -> Result<LibraryTag, AppError> {
    conn.query_row(
        "SELECT t.id, t.name, t.color, t.sort_order,
                (SELECT COUNT(*) FROM doc_tags dt WHERE dt.tag_id = t.id)
         FROM library_tags t WHERE t.id = ?1",
        params![id],
        |row| {
            Ok(LibraryTag {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                sort_order: row.get(3)?,
                doc_count: row.get::<_, i64>(4)? as u64,
            })
        },
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found(format!("找不到标签：{id}")))
}

pub fn list_tags(conn: &Connection) -> Result<Vec<LibraryTag>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT t.id, t.name, t.color, t.sort_order,
                    (SELECT COUNT(*) FROM doc_tags dt WHERE dt.tag_id = t.id)
             FROM library_tags t ORDER BY t.sort_order ASC, t.id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LibraryTag {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                sort_order: row.get(3)?,
                doc_count: row.get::<_, i64>(4)? as u64,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

pub fn create_tag(
    conn: &Connection,
    name: &str,
    color: Option<&str>,
    now: &str,
) -> Result<LibraryTag, AppError> {
    let (display, norm) = normalize_tag_name(name)?;
    let color = validate_color(color)?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM library_tags WHERE name_norm = ?1",
            params![norm],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if exists.is_some() {
        return Err(AppError::tag_exists(format!("标签「{display}」已存在")));
    }
    let sort_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM library_tags",
            [],
            |row| row.get(0),
        )
        .map_err(db_err)?;
    let res = conn.execute(
        "INSERT INTO library_tags(name, name_norm, color, sort_order, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![display, norm, color, sort_order, now],
    );
    if let Err(e) = res {
        let msg = e.to_string().to_lowercase();
        if msg.contains("unique") {
            return Err(AppError::tag_exists(format!("标签「{display}」已存在")));
        }
        return Err(db_err(e));
    }
    tag_by_id(conn, conn.last_insert_rowid())
}

pub fn rename_tag(conn: &Connection, tag_id: i64, name: &str) -> Result<LibraryTag, AppError> {
    let (display, norm) = normalize_tag_name(name)?;
    let _ = tag_by_id(conn, tag_id)?;
    let conflict: Option<i64> = conn
        .query_row(
            "SELECT id FROM library_tags WHERE name_norm = ?1 AND id != ?2",
            params![norm, tag_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if conflict.is_some() {
        return Err(AppError::tag_exists(format!("标签「{display}」已存在")));
    }
    conn.execute(
        "UPDATE library_tags SET name = ?1, name_norm = ?2 WHERE id = ?3",
        params![display, norm, tag_id],
    )
    .map_err(db_err)?;
    tag_by_id(conn, tag_id)
}

pub fn delete_tag(conn: &Connection, tag_id: i64) -> Result<(), AppError> {
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    let n = tx
        .execute("DELETE FROM library_tags WHERE id = ?1", params![tag_id])
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!("找不到标签：{tag_id}")));
    }
    tx.execute("DELETE FROM doc_tags WHERE tag_id = ?1", params![tag_id])
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

pub fn set_doc_tags(conn: &Connection, doc_key: &str, tag_ids: &[i64]) -> Result<Vec<LibraryTag>, AppError> {
    let _ = identity::get_document(conn, doc_key)?;
    let unique: Vec<i64> = tag_ids
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    for id in &unique {
        let _ = tag_by_id(conn, *id)?;
    }
    let now = crate::now_iso_utc();
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    tx.execute("DELETE FROM doc_tags WHERE doc_key = ?1", params![doc_key])
        .map_err(db_err)?;
    for id in &unique {
        tx.execute(
            "INSERT INTO doc_tags(doc_key, tag_id, created_at) VALUES (?1, ?2, ?3)",
            params![doc_key, id, now],
        )
        .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    tags_for_doc(conn, doc_key)
}

/* ------------------------------ 导入与预览 ------------------------------ */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFailure {
    pub path: String,
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryImportResult {
    pub imported: Vec<LibraryItem>,
    pub duplicates: Vec<String>,
    pub unsupported: Vec<String>,
    pub failed: Vec<ImportFailure>,
}

fn error_code_string(e: &AppError) -> String {
    serde_json::to_value(e.code())
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "UNKNOWN".into())
}

fn normalized_fs_path(path: &Path) -> String {
    let p = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    identity::normalize_path(&p.to_string_lossy())
}

fn collect_candidates(
    root: &Path,
    recursive: bool,
    out: &mut Vec<PathBuf>,
    failed: &mut Vec<ImportFailure>,
) {
    let meta = match std::fs::symlink_metadata(root) {
        Ok(m) => m,
        Err(e) => {
            failed.push(ImportFailure {
                path: normalized_fs_path(root),
                code: "NOT_FOUND".into(),
            });
            return;
        }
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_file() {
        out.push(root.to_path_buf());
        return;
    }
    if !meta.is_dir() {
        return;
    }
    fn walk(dir: &Path, recursive: bool, depth: usize, out: &mut Vec<PathBuf>, failed: &mut Vec<ImportFailure>) {
        if depth >= 8 {
            return;
        }
        let rd = match std::fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) => {
                failed.push(ImportFailure {
                    path: dir.to_string_lossy().to_string(),
                    code: "IO_ERROR".into(),
                });
                return;
            }
        };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let p = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_file() {
                out.push(p);
            } else if ft.is_dir() && recursive {
                walk(&p, recursive, depth + 1, out, failed);
            }
        }
    }
    walk(root, recursive, 0, out, failed);
}

pub fn import_paths(
    library: &LibraryDb,
    paths: &[String],
    recursive: bool,
    now: &str,
) -> Result<LibraryImportResult, AppError> {
    let mut result = LibraryImportResult {
        imported: Vec::new(),
        duplicates: Vec::new(),
        unsupported: Vec::new(),
        failed: Vec::new(),
    };
    let mut candidates = Vec::new();
    for raw in paths {
        let root = PathBuf::from(raw);
        collect_candidates(&root, recursive, &mut candidates, &mut result.failed);
    }
    let mut seen = BTreeSet::new();
    for path in candidates {
        let canonical = normalized_fs_path(&path);
        if !seen.insert(identity::path_key(&canonical)) {
            continue;
        }
        let kind = schema_kind_for_path(&canonical);
        if kind == "unknown" {
            result.unsupported.push(canonical);
            continue;
        }
        let bytes = match std::fs::read(&canonical) {
            Ok(b) => b,
            Err(e) => {
                result.failed.push(ImportFailure {
                    path: canonical,
                    code: "IO_ERROR".into(),
                });
                continue;
            }
        };
        let mtime_ns = std::fs::metadata(&canonical)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as i64)
            .unwrap_or(0);
        let hash = crate::fingerprint_hex(&bytes);
        let title = identity::title_from_path(&canonical);
        let path_for_db = canonical.clone();
        let outcome = library.with_conn(|conn| {
            if identity::find_by_path(conn, &canonical)?.is_some() {
                return Ok((None, true));
            }
            let input = ResolveInput {
                canonical_path: &path_for_db,
                kind,
                blake3_hash: &hash,
                size_bytes: bytes.len() as u64,
                mtime_ns,
                title: Some(&title),
                now,
            };
            let outcome = identity::resolve_document(conn, &input)?;
            let item = library_item_by_doc_key(conn, &outcome.doc_key)?;
            Ok((Some(item), false))
        });
        match outcome {
            Ok((Some(item), _)) => result.imported.push(item),
            Ok((None, _)) => result.duplicates.push(canonical),
            Err(e) => result.failed.push(ImportFailure {
                path: canonical,
                code: error_code_string(&e),
            }),
        }
    }
    Ok(result)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPreview {
    pub doc_key: String,
    pub kind: String,
    pub cover_url: Option<String>,
    pub title: String,
    pub authors: Vec<String>,
    pub lines: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub language: Option<String>,
}

fn preview_csv_rows(text: &str, delimiter: char, limit: usize) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cell.push(ch);
            }
            continue;
        }
        match ch {
            '"' if cell.is_empty() => in_quotes = true,
            c if c == delimiter => {
                row.push(std::mem::take(&mut cell));
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                if rows.len() >= limit {
                    return rows;
                }
            }
            '\n' => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                if rows.len() >= limit {
                    return rows;
                }
            }
            _ => cell.push(ch),
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows.truncate(limit);
    rows
}

fn language_from_ext(path: &str) -> Option<String> {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
}

fn image_extension(path: &str) -> bool {
    matches!(
        language_from_ext(path).as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" | "tif" | "tiff" | "ico" | "avif")
    )
}

/// Resolve stale library kinds (old rows may store "text"/"unknown" for images) from the real path.
pub fn effective_kind_for_path(kind: &str, path: &str) -> String {
    if kind == "image" || image_extension(path) {
        "image".to_string()
    } else {
        kind.to_string()
    }
}

pub fn library_preview(
    conn: &Connection,
    doc_key: &str,
    max_lines: Option<u32>,
) -> Result<LibraryPreview, AppError> {
    let doc = identity::get_document(conn, doc_key)?;
    let limit = max_lines.unwrap_or(12).clamp(1, 100) as usize;
    let title = effective_title(&doc);
    let kind = effective_kind_for_path(&doc.kind, &doc.canonical_path);
    let mut preview = LibraryPreview {
        doc_key: doc.doc_key.clone(),
        kind: kind.clone(),
        cover_url: None,
        title,
        authors: Vec::new(),
        lines: Vec::new(),
        rows: Vec::new(),
        language: doc.language.clone(),
    };
    match kind.as_str() {
        "csv" => {
            preview.rows = crate::csv_doc::preview_rows(Path::new(&doc.canonical_path), limit).unwrap_or_default();
        }
        "code" | "markdown" | "text" => {
            let bytes = std::fs::read(&doc.canonical_path)
                .map_err(|e| AppError::io(format!("无法读取预览文件：{e}")))?;
            let text = quire_core::decode_text(&bytes).text;
            preview.lines = text.lines().take(limit).map(|l| l.to_string()).collect();
            if doc.kind == "code" {
                preview.language = preview
                    .language
                    .clone()
                    .or_else(|| crate::code_doc::language_for_file(Path::new(&doc.canonical_path)).map(|(id, _)| id));
            }
        }
        "epub" => {
            let bytes = std::fs::read(&doc.canonical_path)
                .map_err(|e| AppError::io(format!("无法读取预览文件：{e}")))?;
            let limits = quire_office_meta::OfficeLimits::default();
            let book = quire_office_meta::epub::parse_epub(&bytes, &limits)?;
            if !book.title.trim().is_empty() {
                preview.title = book.title.clone();
            }
            preview.authors = book.authors.clone();
            preview.language = book.language.clone().or(doc.language.clone());
            if let Some(cover_href) = book.cover_href.as_deref() {
                if let Ok(Some(_)) = quire_office_meta::epub::read_epub_resource(
                    &bytes, &book, cover_href, &limits,
                ) {
                    preview.cover_url = Some(quire_office_meta::epub::epub_cover_url(doc_key));
                }
            }
        }
        "image" => {
            if Path::new(&doc.canonical_path).is_file() {
                preview.cover_url = Some(image_cover_url(doc_key));
            }
        }
        _ => {}
    }
    Ok(preview)
}

/// library_preview 对图片返回的缩略图 URL（走 quire-asset `/image/key/{docKey}/thumb?size=256`）。
pub fn image_cover_url(doc_key: &str) -> String {
    let encoded = quire_office_meta::epub::percent_encode_path(doc_key);
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/image/key/{encoded}/thumb?size=256")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/image/key/{encoded}/thumb?size=256")
    }
}

/* ------------------------------ 分屏布局 ------------------------------ */

fn default_mode() -> String {
    "single".into()
}
fn default_orientation() -> String {
    "horizontal".into()
}
fn default_ratio() -> f64 {
    0.5
}
fn default_role() -> String {
    "document".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneState {
    #[serde(default)]
    pub doc_key: Option<String>,
    #[serde(default = "default_role")]
    pub role: String,
    #[serde(default)]
    pub locator: Option<Anchor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayout {
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_orientation")]
    pub orientation: String,
    #[serde(default = "default_ratio")]
    pub ratio: f64,
    #[serde(default)]
    pub primary: Option<PaneState>,
    #[serde(default)]
    pub secondary: Option<PaneState>,
}

impl WorkspaceLayout {
    pub fn validate(&self) -> Result<(), AppError> {
        if !matches!(self.mode.as_str(), "single" | "split") {
            return Err(AppError::invalid_argument("布局 mode 只支持 single / split"));
        }
        if !matches!(self.orientation.as_str(), "horizontal" | "vertical") {
            return Err(AppError::invalid_argument(
                "布局 orientation 只支持 horizontal / vertical",
            ));
        }
        if !self.ratio.is_finite() || !(0.2..=0.8).contains(&self.ratio) {
            return Err(AppError::invalid_argument("布局 ratio 必须在 0.2..=0.8 之间"));
        }
        for (name, pane) in [("primary", &self.primary), ("secondary", &self.secondary)] {
            if let Some(p) = pane {
                if !matches!(p.role.as_str(), "document" | "companionNote") {
                    return Err(AppError::invalid_argument(format!(
                        "布局 {name}.role 只支持 document / companionNote"
                    )));
                }
                if let Some(key) = &p.doc_key {
                    if key.trim().is_empty() {
                        return Err(AppError::invalid_argument("布局 docKey 不能为空字符串"));
                    }
                }
                if let Some(a) = &p.locator {
                    a.validate()?;
                }
            }
        }
        Ok(())
    }
}

pub fn workspace_layout_get(
    conn: &Connection,
    layout_key: &str,
) -> Result<Option<(WorkspaceLayout, String)>, AppError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT layout_json, updated_at FROM workspace_layouts WHERE window_label = ?1",
            params![layout_key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_err)?;
    match row {
        None => Ok(None),
        Some((json, updated_at)) => {
            let layout: WorkspaceLayout = serde_json::from_str(&json)
                .map_err(|e| AppError::db_error(format!("布局数据损坏：{e}")))?;
            Ok(Some((layout, updated_at)))
        }
    }
}

pub fn workspace_layout_put(
    conn: &Connection,
    layout_key: &str,
    layout: &WorkspaceLayout,
    now: &str,
) -> Result<String, AppError> {
    if layout_key.trim().is_empty() {
        return Err(AppError::invalid_argument("layoutKey 不能为空"));
    }
    layout.validate()?;
    let json = serde_json::to_string(layout)
        .map_err(|e| AppError::invalid_argument(format!("布局序列化失败：{e}")))?;
    conn.execute(
        "INSERT INTO workspace_layouts(window_label, layout_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(window_label) DO UPDATE SET layout_json = excluded.layout_json, updated_at = excluded.updated_at",
        params![layout_key, json, now],
    )
    .map_err(db_err)?;
    Ok(now.to_string())
}

/* ------------------------------ 伴读笔记 ------------------------------ */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionNote {
    pub source_doc_key: String,
    pub note_doc_key: String,
    pub note_path: String,
    pub note_missing: bool,
    pub updated_at: String,
}

pub fn companion_note_get(
    conn: &Connection,
    source_doc_key: &str,
) -> Result<Option<CompanionNote>, AppError> {
    let row: Option<(String, String, bool, String)> = conn
        .query_row(
            "SELECT c.note_doc_key, d.canonical_path, d.missing, c.updated_at
             FROM companion_notes c JOIN documents d ON d.doc_key = c.note_doc_key
             WHERE c.source_doc_key = ?1",
            params![source_doc_key],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, i64>(2)? != 0,
                    r.get(3)?,
                ))
            },
        )
        .optional()
        .map_err(db_err)?;
    Ok(row.map(|(note_doc_key, note_path, db_missing, updated_at)| CompanionNote {
        source_doc_key: source_doc_key.to_string(),
        note_doc_key,
        note_missing: db_missing || !Path::new(&note_path).exists(),
        note_path,
        updated_at,
    }))
}

fn upsert_companion_note(
    conn: &Connection,
    source_doc_key: &str,
    note_doc_key: &str,
    now: &str,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO companion_notes(source_doc_key, note_doc_key, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(source_doc_key) DO UPDATE SET note_doc_key = excluded.note_doc_key, updated_at = excluded.updated_at",
        params![source_doc_key, note_doc_key, now],
    )
    .map_err(db_err)?;
    Ok(())
}

pub fn companion_note_bind(
    conn: &mut Connection,
    source_doc_key: &str,
    note_doc_key: Option<&str>,
    note_path: Option<&str>,
    now: &str,
) -> Result<CompanionNote, AppError> {
    match (note_doc_key.filter(|s| !s.trim().is_empty()), note_path.filter(|s| !s.trim().is_empty())) {
        (Some(_), Some(_)) | (None, None) => {
            return Err(AppError::invalid_argument(
                "noteDocKey 与 notePath 必须且只能提供一个",
            ));
        }
        _ => {}
    }
    let _ = identity::get_document(conn, source_doc_key)?;
    let resolved_key = if let Some(key) = note_doc_key.filter(|s| !s.trim().is_empty()) {
        let _ = identity::get_document(conn, key)?;
        key.to_string()
    } else {
        let raw = note_path.unwrap().trim();
        let path = PathBuf::from(raw);
        if !path.is_file() {
            return Err(AppError::not_found(format!("伴读笔记文件不存在：{raw}")));
        }
        let canonical = normalized_fs_path(&path);
        let bytes = std::fs::read(&canonical)
            .map_err(|e| AppError::io(format!("无法读取伴读笔记：{e}")))?;
        let meta = std::fs::metadata(&canonical).map_err(|e| AppError::io(e.to_string()))?;
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as i64)
            .unwrap_or(0);
        let hash = crate::fingerprint_hex(&bytes);
        let title = identity::title_from_path(&canonical);
        let kind = schema_kind_for_path(&canonical);
        let input = ResolveInput {
            canonical_path: &canonical,
            kind,
            blake3_hash: &hash,
            size_bytes: bytes.len() as u64,
            mtime_ns,
            title: Some(&title),
            now,
        };
        identity::resolve_document(conn, &input)?.doc_key
    };
    upsert_companion_note(conn, source_doc_key, &resolved_key, now)?;
    companion_note_get(conn, source_doc_key)?
        .ok_or_else(|| AppError::db_error("伴读笔记绑定写入后无法读取"))
}

fn sanitize_file_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim().to_string();
    if trimmed.is_empty() {
        "未命名".into()
    } else {
        trimmed
    }
}

pub fn companion_note_create(
    conn: &mut Connection,
    default_notes_dir: &Path,
    source_doc_key: &str,
    target_dir: Option<&Path>,
    now: &str,
) -> Result<CompanionNote, AppError> {
    let source = identity::get_document(conn, source_doc_key)?;
    let dir = target_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| default_notes_dir.to_path_buf());
    if dir.exists() && !dir.is_dir() {
        return Err(AppError::target_exists(dir.to_string_lossy().to_string()));
    }
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::save_failed(format!("无法创建伴读笔记目录：{e}")))?;
    let stem = sanitize_file_stem(&identity::title_from_path(&source.canonical_path));
    let mut candidate = dir.join(format!("{stem}-笔记.md"));
    let mut seq = 2u32;
    while candidate.exists() {
        candidate = dir.join(format!("{stem}-笔记 ({seq}).md"));
        seq += 1;
    }
    let body = format!(
        "# {stem} 伴读笔记\n\n[回到原文](quire://open?doc={source_doc_key})\n\n"
    );
    atomic_write(&candidate, body.as_bytes())?;
    let canonical = normalized_fs_path(&candidate);
    let bytes = body.as_bytes();
    let meta = match std::fs::metadata(&canonical) {
        Ok(m) => m,
        Err(e) => {
            let _ = std::fs::remove_file(&candidate);
            return Err(AppError::save_failed(format!("无法读取新伴读笔记：{e}")));
        }
    };
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0);
    let hash = crate::fingerprint_hex(bytes);
    let title = format!("{stem} 伴读笔记");
    let input = ResolveInput {
        canonical_path: &canonical,
        kind: "markdown",
        blake3_hash: &hash,
        size_bytes: bytes.len() as u64,
        mtime_ns,
        title: Some(&title),
        now,
    };
    let outcome = match identity::resolve_document(conn, &input) {
        Ok(o) => o,
        Err(e) => {
            let _ = std::fs::remove_file(&canonical);
            return Err(e);
        }
    };
    if let Err(e) = upsert_companion_note(conn, source_doc_key, &outcome.doc_key, now) {
        // 仅清理本轮新建文件；不触碰既有同伴笔记。
        let _ = std::fs::remove_file(&canonical);
        return Err(e);
    }
    companion_note_get(conn, source_doc_key)?
        .ok_or_else(|| AppError::db_error("伴读笔记创建后无法读取"))
}

pub fn companion_note_unbind(conn: &Connection, source_doc_key: &str) -> Result<(), AppError> {
    let n = conn
        .execute(
            "DELETE FROM companion_notes WHERE source_doc_key = ?1",
            params![source_doc_key],
        )
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!(
            "原文尚未绑定伴读笔记：{source_doc_key}"
        )));
    }
    Ok(())
}