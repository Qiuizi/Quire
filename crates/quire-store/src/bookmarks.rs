//! 书签读写。

use quire_core::AppError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::anchor::{anchor_matches_doc, parse_anchor, Anchor};
use crate::db::db_err;
use crate::identity::find_document;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub label: Option<String>,
    pub anchor: Option<Anchor>,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct BookmarkInput {
    pub id: Option<String>,
    pub label: Option<String>,
    pub anchor: Option<Anchor>,
}

impl BookmarkInput {
    pub fn from_value(value: &serde_json::Value) -> Result<Self, AppError> {
        let obj = value
            .as_object()
            .ok_or_else(|| AppError::invalid_argument("bookmark 必须是对象"))?;
        let anchor = match obj.get("anchor") {
            Some(v) => parse_anchor(v)?,
            None => None,
        };
        let id = match obj.get("id") {
            None | Some(serde_json::Value::Null) => None,
            Some(v) => Some(
                v.as_str()
                    .ok_or_else(|| AppError::invalid_argument("bookmark.id 必须是字符串"))?
                    .to_string(),
            ),
        };
        let label = match obj.get("label") {
            None | Some(serde_json::Value::Null) => None,
            Some(v) => Some(
                v.as_str()
                    .ok_or_else(|| AppError::invalid_argument("bookmark.label 必须是字符串"))?
                    .to_string(),
            ),
        };
        Ok(Self {
            id: id.filter(|s| !s.is_empty()),
            label,
            anchor,
        })
    }
}

fn row_to_bookmark(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bookmark> {
    let anchor_json: String = row.get(2)?;
    let anchor = if anchor_json.trim().is_empty() || anchor_json == "null" {
        None
    } else {
        serde_json::from_str::<Anchor>(&anchor_json).ok()
    };
    Ok(Bookmark {
        id: row.get(0)?,
        label: row.get(1)?,
        anchor,
        created_at: row.get(3)?,
    })
}

pub fn list_bookmarks(conn: &Connection, doc_key: &str) -> Result<Vec<Bookmark>, AppError> {
    if find_document(conn, doc_key)?.is_none() {
        return Err(AppError::not_found(format!("找不到文档记录：{doc_key}")));
    }
    let mut stmt = conn
        .prepare("SELECT id, label, anchor_json, created_at FROM bookmarks WHERE doc_key = ?1 ORDER BY created_at ASC, id ASC")
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![doc_key], row_to_bookmark)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

fn get_bookmark(conn: &Connection, doc_key: &str, id: &str) -> Result<Bookmark, AppError> {
    conn.query_row(
        "SELECT id, label, anchor_json, created_at FROM bookmarks WHERE id = ?1 AND doc_key = ?2",
        params![id, doc_key],
        row_to_bookmark,
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found(format!("找不到书签：{id}")))
}

pub fn put_bookmark(
    conn: &mut Connection,
    doc_key: &str,
    input: &BookmarkInput,
    now: &str,
) -> Result<Bookmark, AppError> {
    let doc = find_document(conn, doc_key)?
        .ok_or_else(|| AppError::not_found(format!("找不到文档记录：{doc_key}")))?;
    if let Some(anchor) = &input.anchor {
        anchor.validate()?;
        if !anchor_matches_doc(anchor.kind_str(), &doc.kind) {
            return Err(AppError::invalid_argument(format!(
                "锚点类型 {} 与文档类型 {} 不匹配",
                anchor.kind_str(),
                doc.kind
            )));
        }
    }
    let (anchor_kind, anchor_json) = match &input.anchor {
        Some(a) => (
            a.kind_str().to_string(),
            serde_json::to_string(a).map_err(|e| AppError::invalid_argument(e.to_string()))?,
        ),
        None => ("text".to_string(), "null".to_string()),
    };
    let id = if let Some(id) = &input.id {
        let n = conn
            .execute(
                "UPDATE bookmarks SET label = ?1, anchor_kind = ?2, anchor_json = ?3 WHERE id = ?4 AND doc_key = ?5",
                params![input.label, anchor_kind, anchor_json, id, doc_key],
            )
            .map_err(db_err)?;
        if n == 0 {
            return Err(AppError::not_found(format!("找不到书签：{id}")));
        }
        id.clone()
    } else {
        let id = crate::new_id();
        conn.execute(
            "INSERT INTO bookmarks(id, doc_key, anchor_kind, anchor_json, label, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, doc_key, anchor_kind, anchor_json, input.label, now],
        )
        .map_err(db_err)?;
        id
    };
    get_bookmark(conn, doc_key, &id)
}

pub fn delete_bookmark(conn: &Connection, doc_key: &str, id: &str) -> Result<(), AppError> {
    let n = conn
        .execute(
            "DELETE FROM bookmarks WHERE id = ?1 AND doc_key = ?2",
            params![id, doc_key],
        )
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!("找不到书签：{id}")));
    }
    Ok(())
}