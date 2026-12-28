//! 独立索引库 `quire-index.sqlite`：chunks + index_state + fts_tri + fts_cjk。
//! 索引库损坏或版本不匹配时直接删除重建，绝不触碰真相库。

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use quire_core::AppError;
use rusqlite::{params, Connection};

use crate::cjk_terms;
use crate::db::db_err;
use crate::query_router::{ClauseTable, QueryClause};
use crate::text_source::TextUnit;

pub const INDEX_SCHEMA_VERSION: i32 = 1;
/// 抽取器版本：文本抽取规则变更时 +1，触发全库重新索引（T3 接入 Office 时升级）。
pub const EXTRACTOR_VERSION: u32 = 1;

pub struct IndexDb {
    path: Option<PathBuf>,
    conn: Mutex<Connection>,
}

impl IndexDb {
    pub fn open(path: impl AsRef<std::path::Path>) -> Result<Self, AppError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| AppError::io(format!("无法创建索引目录：{e}")))?;
            }
        }
        match Self::try_open(&path) {
            Ok(db) => Ok(db),
            Err(_) => {
                for suffix in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
                }
                Self::try_open(&path)
            }
        }
    }

    fn try_open(path: &std::path::Path) -> Result<Self, AppError> {
        let mut conn = Connection::open(path).map_err(db_err)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(db_err)?;
        let _mode: String = conn
            .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
            .map_err(db_err)?;
        conn.execute_batch("PRAGMA synchronous=NORMAL;").map_err(db_err)?;
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(db_err)?;
        if version != INDEX_SCHEMA_VERSION {
            recreate_schema(&mut conn)?;
        }
        // 触碰核心表，尽早发现损坏文件（file is not a database）。
        let _n: i64 = conn
            .query_row("SELECT COUNT(*) FROM index_state", [], |r| r.get(0))
            .map_err(db_err)?;
        Ok(Self {
            path: Some(path.to_path_buf()),
            conn: Mutex::new(conn),
        })
    }

    pub fn open_in_memory() -> Result<Self, AppError> {
        let mut conn = Connection::open_in_memory().map_err(db_err)?;
        recreate_schema(&mut conn)?;
        Ok(Self {
            path: None,
            conn: Mutex::new(conn),
        })
    }

    pub fn path(&self) -> Option<&std::path::Path> {
        self.path.as_deref()
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T, AppError>) -> Result<T, AppError> {
        let mut guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }
}

fn recreate_schema(conn: &mut Connection) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    tx.execute_batch(
        "DROP TABLE IF EXISTS fts_tri;
         DROP TABLE IF EXISTS fts_cjk;
         DROP TABLE IF EXISTS chunks;
         DROP TABLE IF EXISTS index_state;",
    )
    .map_err(db_err)?;
    tx.execute_batch(include_str!("migrations/index_0001.sql"))
        .map_err(db_err)?;
    tx.pragma_update(None, "user_version", INDEX_SCHEMA_VERSION)
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

/// 清空全部索引数据（保留表结构），用于 `library_index_rebuild`。
pub fn clear_index(conn: &mut Connection) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    tx.execute_batch(
        "DELETE FROM fts_tri; DELETE FROM fts_cjk; DELETE FROM chunks; DELETE FROM index_state;",
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

/* ------------------------------ index_state ------------------------------ */

#[derive(Debug, Clone, PartialEq)]
pub struct IndexStateRow {
    pub doc_key: String,
    pub blake3_hash: String,
    pub extractor_version: u32,
    pub indexed_at: String,
    pub status: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct IndexCounts {
    pub indexed: u64,
    pub failed: u64,
    pub skipped: u64,
    pub total: u64,
}

pub fn get_index_state(conn: &Connection, doc_key: &str) -> Result<Option<IndexStateRow>, AppError> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT doc_key, blake3_hash, extractor_version, indexed_at, status FROM index_state WHERE doc_key = ?1",
        params![doc_key],
        |row| {
            Ok(IndexStateRow {
                doc_key: row.get(0)?,
                blake3_hash: row.get(1)?,
                extractor_version: row.get::<_, i64>(2)? as u32,
                indexed_at: row.get(3)?,
                status: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 该文档是否需要（重新）索引。
pub fn index_needs_update(
    conn: &Connection,
    doc_key: &str,
    hash: &str,
    extractor_version: u32,
) -> Result<bool, AppError> {
    Ok(match get_index_state(conn, doc_key)? {
        None => true,
        Some(state) => {
            state.status == "failed"
                || state.blake3_hash != hash
                || state.extractor_version != extractor_version
        }
    })
}

pub fn set_index_state(
    conn: &Connection,
    doc_key: &str,
    hash: &str,
    extractor_version: u32,
    status: &str,
    now: &str,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO index_state(doc_key, blake3_hash, extractor_version, indexed_at, status) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(doc_key) DO UPDATE SET blake3_hash = excluded.blake3_hash, extractor_version = excluded.extractor_version, indexed_at = excluded.indexed_at, status = excluded.status",
        params![doc_key, hash, extractor_version as i64, now, status],
    )
    .map_err(db_err)?;
    Ok(())
}

pub fn index_counts(conn: &Connection) -> Result<IndexCounts, AppError> {
    let mut counts = IndexCounts::default();
    let mut stmt = conn
        .prepare("SELECT status, COUNT(*) FROM index_state GROUP BY status")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    for (status, n) in rows {
        let n = n as u64;
        counts.total += n;
        match status.as_str() {
            "indexed" => counts.indexed += n,
            "failed" => counts.failed += n,
            "skipped" => counts.skipped += n,
            _ => {}
        }
    }
    Ok(counts)
}

/* ------------------------------ chunks / FTS ------------------------------ */

#[derive(Debug, Clone, PartialEq)]
pub struct ChunkRow {
    pub chunk_id: i64,
    pub doc_key: String,
    pub blake3_hash: String,
    pub unit_kind: String,
    pub unit_index: u32,
    pub locator_json: String,
    pub body: String,
}

/// 删除某文档的全部旧 chunk 及 FTS 行（同一事务内保证一致）。
fn delete_chunks_in_tx(tx: &rusqlite::Transaction<'_>, doc_key: &str) -> Result<(), AppError> {
    let old: Vec<(i64, String)> = {
        let mut stmt = tx
            .prepare("SELECT chunk_id, body FROM chunks WHERE doc_key = ?1")
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![doc_key], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?;
        rows
    };
    for (chunk_id, body) in old {
        tx.execute(
            "INSERT INTO fts_tri(fts_tri, rowid, body) VALUES('delete', ?1, ?2)",
            params![chunk_id, body],
        )
        .map_err(db_err)?;
        tx.execute("DELETE FROM fts_cjk WHERE rowid = ?1", params![chunk_id])
            .map_err(db_err)?;
    }
    tx.execute("DELETE FROM chunks WHERE doc_key = ?1", params![doc_key])
        .map_err(db_err)?;
    Ok(())
}

/// 同一事务内：删旧 chunks + FTS 行 → 写新 chunks → 写 fts_tri / fts_cjk → 更新 index_state。
pub fn replace_document_chunks(
    conn: &mut Connection,
    doc_key: &str,
    hash: &str,
    extractor_version: u32,
    units: &[TextUnit],
    now: &str,
) -> Result<(), AppError> {
    let status = if units.is_empty() { "skipped" } else { "indexed" };
    let tx = conn.transaction().map_err(db_err)?;
    delete_chunks_in_tx(&tx, doc_key)?;
    for unit in units {
        let locator_json = unit.locator.to_string();
        tx.execute(
            "INSERT INTO chunks(doc_key, blake3_hash, unit_kind, unit_index, locator_json, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                doc_key,
                hash,
                unit.unit_kind,
                unit.unit_index as i64,
                locator_json,
                unit.body
            ],
        )
        .map_err(db_err)?;
        let chunk_id = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO fts_tri(rowid, body) VALUES (?1, ?2)",
            params![chunk_id, unit.body],
        )
        .map_err(db_err)?;
        tx.execute(
            "INSERT INTO fts_cjk(rowid, terms) VALUES (?1, ?2)",
            params![chunk_id, cjk_terms::split_terms(&unit.body)],
        )
        .map_err(db_err)?;
    }
    tx.execute(
        "INSERT INTO index_state(doc_key, blake3_hash, extractor_version, indexed_at, status) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(doc_key) DO UPDATE SET blake3_hash = excluded.blake3_hash, extractor_version = excluded.extractor_version, indexed_at = excluded.indexed_at, status = excluded.status",
        params![doc_key, hash, extractor_version as i64, now, status],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

/// 标记为 failed / skipped 并清掉旧 chunks。
pub fn set_document_status_without_chunks(
    conn: &mut Connection,
    doc_key: &str,
    hash: &str,
    extractor_version: u32,
    status: &str,
    now: &str,
) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    delete_chunks_in_tx(&tx, doc_key)?;
    tx.execute(
        "INSERT INTO index_state(doc_key, blake3_hash, extractor_version, indexed_at, status) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(doc_key) DO UPDATE SET blake3_hash = excluded.blake3_hash, extractor_version = excluded.extractor_version, indexed_at = excluded.indexed_at, status = excluded.status",
        params![doc_key, hash, extractor_version as i64, now, status],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

/// 逐子句查询并在 chunk_id 上求交集。
pub fn query_chunk_ids(conn: &Connection, clauses: &[QueryClause]) -> Result<Vec<i64>, AppError> {
    let mut result: Option<BTreeSet<i64>> = None;
    for clause in clauses {
        let phrase = clause.fts_phrase();
        let sql = match clause.table {
            ClauseTable::Trigram => "SELECT rowid FROM fts_tri WHERE fts_tri MATCH ?1",
            ClauseTable::Cjk => "SELECT rowid FROM fts_cjk WHERE fts_cjk MATCH ?1",
        };
        let mut stmt = conn.prepare(sql).map_err(db_err)?;
        let ids: BTreeSet<i64> = stmt
            .query_map(params![phrase], |row| row.get::<_, i64>(0))
            .map_err(db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?
            .into_iter()
            .collect();
        result = Some(match result {
            None => ids,
            Some(acc) => acc.intersection(&ids).copied().collect(),
        });
        if result.as_ref().map(|s| s.is_empty()).unwrap_or(false) {
            break;
        }
    }
    Ok(result.map(|s| s.into_iter().collect()).unwrap_or_default())
}

/// 按 chunk_id 批量取回正文，按文档与单元序号排序。
pub fn load_chunks_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<ChunkRow>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(ids.len());
    for batch in ids.chunks(400) {
        let placeholders = std::iter::repeat("?").take(batch.len()).collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT chunk_id, doc_key, blake3_hash, unit_kind, unit_index, locator_json, body FROM chunks WHERE chunk_id IN ({placeholders}) ORDER BY doc_key ASC, unit_index ASC, chunk_id ASC"
        );
        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(batch.iter()), |row| {
                Ok(ChunkRow {
                    chunk_id: row.get(0)?,
                    doc_key: row.get(1)?,
                    blake3_hash: row.get(2)?,
                    unit_kind: row.get(3)?,
                    unit_index: row.get::<_, i64>(4)? as u32,
                    locator_json: row.get(5)?,
                    body: row.get(6)?,
                })
            })
            .map_err(db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?;
        out.extend(rows);
    }
    Ok(out)
}

/// 直接读取全部 chunks（诊断 / 测试）。
pub fn list_all_chunks(conn: &Connection) -> Result<Vec<ChunkRow>, AppError> {
    let mut stmt = conn
        .prepare("SELECT chunk_id, doc_key, blake3_hash, unit_kind, unit_index, locator_json, body FROM chunks ORDER BY doc_key ASC, unit_index ASC, chunk_id ASC")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ChunkRow {
                chunk_id: row.get(0)?,
                doc_key: row.get(1)?,
                blake3_hash: row.get(2)?,
                unit_kind: row.get(3)?,
                unit_index: row.get::<_, i64>(4)? as u32,
                locator_json: row.get(5)?,
                body: row.get(6)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}