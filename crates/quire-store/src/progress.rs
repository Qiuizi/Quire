//! 阅读进度读写。

use quire_core::AppError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::anchor::{parse_anchor, Anchor};
use crate::db::db_err;
use crate::identity::find_document;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingProgress {
    pub locator: Option<Anchor>,
    pub progress: Option<f64>,
    pub zoom: Option<f64>,
    pub updated_at: String,
}

pub fn get_progress(conn: &Connection, doc_key: &str) -> Result<Option<ReadingProgress>, AppError> {
    if find_document(conn, doc_key)?.is_none() {
        return Err(AppError::not_found(format!("找不到文档记录：{doc_key}")));
    }
    let row: Option<(String, Option<f64>, Option<f64>, String)> = conn
        .query_row(
            "SELECT locator_json, progress, zoom, updated_at FROM reading_progress WHERE doc_key = ?1",
            params![doc_key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(db_err)?;
    Ok(row.map(|(locator_json, progress, zoom, updated_at)| {
        let locator = if locator_json.trim().is_empty() || locator_json == "null" {
            None
        } else {
            serde_json::from_str::<Anchor>(&locator_json).ok()
        };
        ReadingProgress {
            locator,
            progress,
            zoom,
            updated_at,
        }
    }))
}

pub fn put_progress(
    conn: &Connection,
    doc_key: &str,
    locator: &serde_json::Value,
    progress: Option<f64>,
    zoom: Option<f64>,
    now: &str,
) -> Result<ReadingProgress, AppError> {
    if find_document(conn, doc_key)?.is_none() {
        return Err(AppError::not_found(format!("找不到文档记录：{doc_key}")));
    }
    let anchor = parse_anchor(locator)?;
    if let Some(p) = progress {
        if !p.is_finite() || !(0.0..=1.0).contains(&p) {
            return Err(AppError::invalid_argument("progress 必须是 0..1 的有限数值"));
        }
    }
    if let Some(z) = zoom {
        if !z.is_finite() || z <= 0.0 {
            return Err(AppError::invalid_argument("zoom 必须是正有限数值"));
        }
    }
    let locator_json = match &anchor {
        Some(a) => serde_json::to_string(a)
            .map_err(|e| AppError::invalid_argument(format!("locator 序列化失败：{e}")))?,
        None => "null".to_string(),
    };
    conn.execute(
        "INSERT INTO reading_progress(doc_key, locator_json, progress, zoom, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(doc_key) DO UPDATE SET locator_json = excluded.locator_json, progress = excluded.progress, zoom = excluded.zoom, updated_at = excluded.updated_at",
        params![doc_key, locator_json, progress, zoom, now],
    )
    .map_err(db_err)?;
    Ok(ReadingProgress {
        locator: anchor,
        progress,
        zoom,
        updated_at: now.to_string(),
    })
}