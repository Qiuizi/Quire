//! 批注 / 高亮的真相库读写（软删除、恢复、重新锚定写回）。

use quire_core::AppError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::anchor::{anchor_matches_doc, default_anchor_kind, parse_anchor, Anchor};
use crate::db::db_err;
use crate::identity::find_document;

pub const COLORS: [&str; 4] = ["amber", "mist", "sage", "lotus"];
pub const LEGACY_COLORS: [&str; 2] = ["blue", "rose"];
pub const KINDS: [&str; 5] = ["highlight", "underline", "strikeout", "note", "area"];
pub const ANCHOR_STATES: [&str; 3] = ["ok", "reanchored", "orphaned"];

/// 对外 Annotation 结构（camelCase）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub kind: String,
    pub color: String,
    pub quote: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote_suffix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub page: Option<u32>,
    pub anchor: Option<Anchor>,
    pub anchor_state: String,
    pub orphaned: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// 写入用输入（id 省略表示新建；createdAt/updatedAt/orphaned 由后端生成）。
#[derive(Debug, Clone)]
pub struct AnnotationInput {
    pub id: Option<String>,
    pub kind: String,
    pub color: String,
    pub quote: String,
    pub quote_prefix: Option<String>,
    pub quote_suffix: Option<String>,
    pub note: Option<String>,
    pub anchor: Option<Anchor>,
    pub anchor_state: Option<String>,
}

impl AnnotationInput {
    /// 从 IPC JSON 解析；锚点或字段非法一律返回 INVALID_ARGUMENT。
    pub fn from_value(value: &serde_json::Value) -> Result<Self, AppError> {
        let obj = value
            .as_object()
            .ok_or_else(|| AppError::invalid_argument("annotation 必须是对象"))?;
        let get_str = |key: &str| -> Option<String> {
            obj.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
        };
        let kind = get_str("kind").ok_or_else(|| AppError::invalid_argument("annotation.kind 缺失"))?;
        let color = get_str("color").unwrap_or_else(|| "amber".to_string());
        let quote = get_str("quote").unwrap_or_default();
        let anchor = match obj.get("anchor") {
            Some(v) => parse_anchor(v)?,
            None => None,
        };
        let id = match obj.get("id") {
            None | Some(serde_json::Value::Null) => None,
            Some(v) => Some(
                v.as_str()
                    .ok_or_else(|| AppError::invalid_argument("annotation.id 必须是字符串"))?
                    .to_string(),
            ),
        };
        Ok(Self {
            id: id.filter(|s| !s.is_empty()),
            kind,
            color,
            quote,
            quote_prefix: get_str("quotePrefix"),
            quote_suffix: get_str("quoteSuffix"),
            note: get_str("note"),
            anchor,
            anchor_state: get_str("anchorState"),
        })
    }
}

fn parse_stored_anchor(json: &str) -> Option<Anchor> {
    if json.trim().is_empty() || json == "null" {
        return None;
    }
    serde_json::from_str::<Anchor>(json).ok()
}

fn row_to_annotation(row: &rusqlite::Row<'_>) -> rusqlite::Result<Annotation> {
    let anchor_json: String = row.get(3)?;
    let anchor = parse_stored_anchor(&anchor_json);
    let anchor_state: String = row.get(8)?;
    let page = anchor.as_ref().and_then(|a| a.page());
    let orphaned = anchor_state == "orphaned";
    Ok(Annotation {
        id: row.get(0)?,
        kind: row.get(1)?,
        color: row.get::<_, Option<String>>(2)?.unwrap_or_else(|| "amber".into()),
        quote: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
        quote_prefix: row.get(5)?,
        quote_suffix: row.get(6)?,
        note: row.get(7)?,
        page,
        anchor,
        anchor_state,
        orphaned,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

const ANN_COLS: &str =
    "id, kind, color, anchor_json, quote_exact, quote_prefix, quote_suffix, body_md, anchor_state, created_at, updated_at";

fn ensure_doc_exists(conn: &Connection, doc_key: &str) -> Result<(), AppError> {
    if find_document(conn, doc_key)?.is_none() {
        return Err(AppError::not_found(format!("找不到文档记录：{doc_key}")));
    }
    Ok(())
}

/// 列出未软删除的批注，按 sort_key、created_at、id 排序。
pub fn list_annotations(conn: &Connection, doc_key: &str) -> Result<Vec<Annotation>, AppError> {
    ensure_doc_exists(conn, doc_key)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {ANN_COLS} FROM annotations WHERE doc_key = ?1 AND deleted_at IS NULL ORDER BY sort_key ASC, created_at ASC, id ASC"
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![doc_key], row_to_annotation)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

fn get_annotation_row(
    conn: &Connection,
    doc_key: &str,
    id: &str,
    include_deleted: bool,
) -> Result<Annotation, AppError> {
    let sql = if include_deleted {
        format!("SELECT {ANN_COLS} FROM annotations WHERE id = ?1 AND doc_key = ?2")
    } else {
        format!(
            "SELECT {ANN_COLS} FROM annotations WHERE id = ?1 AND doc_key = ?2 AND deleted_at IS NULL"
        )
    };
    conn.query_row(&sql, params![id, doc_key], row_to_annotation)
        .optional()
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found(format!("找不到批注：{id}")))
}

pub fn get_annotation(conn: &Connection, doc_key: &str, id: &str) -> Result<Annotation, AppError> {
    get_annotation_row(conn, doc_key, id, false)
}

fn legacy_color_for_existing(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT color FROM annotations WHERE id = ?1",
        params![id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .ok()
    .flatten()
    .flatten()
}

fn validate_input(
    conn: &Connection,
    doc_kind: &str,
    input: &AnnotationInput,
) -> Result<(), AppError> {
    if !KINDS.contains(&input.kind.as_str()) {
        return Err(AppError::invalid_argument(format!(
            "不支持的批注类型：{}",
            input.kind
        )));
    }
    let is_modern = COLORS.contains(&input.color.as_str());
    if !is_modern {
        let legacy_ok = LEGACY_COLORS.contains(&input.color.as_str())
            && input
                .id
                .as_deref()
                .and_then(|id| legacy_color_for_existing(conn, id))
                .as_deref()
                == Some(input.color.as_str());
        if !legacy_ok {
            return Err(AppError::invalid_argument(format!(
                "不支持的批注颜色：{}（只接受 amber / mist / sage / lotus）",
                input.color
            )));
        }
    }
    if input.kind != "note" && input.quote.trim().is_empty() {
        return Err(AppError::invalid_argument("高亮 / 下划线批注必须带 quote"));
    }
    if let Some(anchor) = &input.anchor {
        anchor.validate()?;
        if !anchor_matches_doc(anchor.kind_str(), doc_kind) {
            return Err(AppError::invalid_argument(format!(
                "锚点类型 {} 与文档类型 {} 不匹配",
                anchor.kind_str(),
                doc_kind
            )));
        }
    }
    if let Some(state) = &input.anchor_state {
        if !ANCHOR_STATES.contains(&state.as_str()) {
            return Err(AppError::invalid_argument(format!(
                "不支持的锚点状态：{state}"
            )));
        }
    }
    Ok(())
}

/// 新建或更新一条批注；返回保存后的完整记录。
pub fn put_annotation(
    conn: &mut Connection,
    doc_key: &str,
    input: &AnnotationInput,
    now: &str,
) -> Result<Annotation, AppError> {
    let doc = find_document(conn, doc_key)?
        .ok_or_else(|| AppError::not_found(format!("找不到文档记录：{doc_key}")))?;
    validate_input(conn, &doc.kind, input)?;

    let (anchor_kind, anchor_json) = match &input.anchor {
        Some(a) => (
            a.kind_str().to_string(),
            serde_json::to_string(a)
                .map_err(|e| AppError::invalid_argument(format!("锚点序列化失败：{e}")))?,
        ),
        None => (default_anchor_kind(&doc.kind).to_string(), "null".to_string()),
    };
    let anchor_state = input.anchor_state.clone().unwrap_or_else(|| "ok".to_string());
    let sort_key = input
        .anchor
        .as_ref()
        .map(|a| a.sort_key())
        .unwrap_or_else(|| "zzzz".to_string());

    let tx = conn.transaction().map_err(db_err)?;
    let saved_id = if let Some(id) = &input.id {
        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM annotations WHERE id = ?1 AND doc_key = ?2",
                params![id, doc_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;
        if exists.is_none() {
            return Err(AppError::not_found(format!("找不到批注：{id}")));
        }
        tx.execute(
            "UPDATE annotations SET kind = ?1, anchor_kind = ?2, anchor_json = ?3, quote_exact = ?4, quote_prefix = ?5, quote_suffix = ?6, body_md = ?7, color = ?8, content_hash = ?9, anchor_state = ?10, sort_key = ?11, updated_at = ?12, deleted_at = NULL WHERE id = ?13 AND doc_key = ?14",
            params![
                input.kind,
                anchor_kind,
                anchor_json,
                input.quote,
                input.quote_prefix,
                input.quote_suffix,
                input.note,
                input.color,
                doc.blake3_hash,
                anchor_state,
                sort_key,
                now,
                id,
                doc_key
            ],
        )
        .map_err(db_err)?;
        id.clone()
    } else {
        let id = crate::new_id();
        tx.execute(
            "INSERT INTO annotations(id, doc_key, kind, anchor_kind, anchor_json, anchor_version, quote_exact, quote_prefix, quote_suffix, body_md, color, content_hash, anchor_state, sort_key, created_at, updated_at, deleted_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, NULL)",
            params![
                id,
                doc_key,
                input.kind,
                anchor_kind,
                anchor_json,
                input.quote,
                input.quote_prefix,
                input.quote_suffix,
                input.note,
                input.color,
                doc.blake3_hash,
                anchor_state,
                sort_key,
                now
            ],
        )
        .map_err(db_err)?;
        id
    };
    tx.commit().map_err(db_err)?;
    get_annotation_row(conn, doc_key, &saved_id, true)
}

/// 软删除（写 deleted_at）；已删除或不存在返回 NOT_FOUND。
pub fn delete_annotation(
    conn: &Connection,
    doc_key: &str,
    id: &str,
    now: &str,
) -> Result<(), AppError> {
    let n = conn
        .execute(
            "UPDATE annotations SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2 AND doc_key = ?3 AND deleted_at IS NULL",
            params![now, id, doc_key],
        )
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!("找不到批注：{id}")));
    }
    Ok(())
}

/// 恢复被软删除的批注（清除 deleted_at），内容不变。
pub fn restore_annotation(
    conn: &Connection,
    doc_key: &str,
    id: &str,
    now: &str,
) -> Result<Annotation, AppError> {
    let _ = now;
    let n = conn
        .execute(
            "UPDATE annotations SET deleted_at = NULL WHERE id = ?1 AND doc_key = ?2",
            params![id, doc_key],
        )
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!("找不到批注：{id}")));
    }
    get_annotation_row(conn, doc_key, id, true)
}

/* --------------------------- 重新锚定辅助 --------------------------- */

/// 重新锚定时需要读取的批注字段（含已软删除？不，已删除的不参与）。
#[derive(Debug, Clone)]
pub struct ReanchorItem {
    pub id: String,
    pub anchor: Option<Anchor>,
    pub quote: String,
    pub quote_prefix: Option<String>,
    pub quote_suffix: Option<String>,
    pub content_hash: String,
    pub anchor_state: String,
}

pub fn annotations_for_reanchor(
    conn: &Connection,
    doc_key: &str,
) -> Result<Vec<ReanchorItem>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, anchor_json, quote_exact, quote_prefix, quote_suffix, content_hash, anchor_state FROM annotations WHERE doc_key = ?1 AND deleted_at IS NULL ORDER BY sort_key ASC, created_at ASC, id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![doc_key], |row| {
            let anchor_json: String = row.get(1)?;
            Ok(ReanchorItem {
                id: row.get(0)?,
                anchor: parse_stored_anchor(&anchor_json),
                quote: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                quote_prefix: row.get(3)?,
                quote_suffix: row.get(4)?,
                content_hash: row.get(5)?,
                anchor_state: row.get(6)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

/// 写回重新锚定结果（不修改 updated_at；保留用户可见的编辑时间）。
pub fn update_reanchor_result(
    conn: &Connection,
    id: &str,
    anchor: Option<&Anchor>,
    anchor_state: &str,
    content_hash: &str,
) -> Result<(), AppError> {
    let anchor_json = match anchor {
        Some(a) => serde_json::to_string(a)
            .map_err(|e| AppError::db_error(format!("锚点序列化失败：{e}")))?,
        None => "null".to_string(),
    };
    let sort_key = anchor
        .map(|a| a.sort_key())
        .unwrap_or_else(|| "zzzz".to_string());
    conn.execute(
        "UPDATE annotations SET anchor_json = ?1, anchor_state = ?2, content_hash = ?3, sort_key = ?4 WHERE id = ?5",
        params![anchor_json, anchor_state, content_hash, sort_key, id],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 文档哈希更新后，同步所有批注的 content_hash（仅在重新锚定流程后调用）。
pub fn set_doc_annotations_hash(
    conn: &Connection,
    doc_key: &str,
    hash: &str,
) -> Result<(), AppError> {
    conn.execute(
        "UPDATE annotations SET content_hash = ?1 WHERE doc_key = ?2 AND deleted_at IS NULL",
        params![hash, doc_key],
    )
    .map_err(db_err)?;
    Ok(())
}