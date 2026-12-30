//! 真相库连接、WAL / 外键设置、PRAGMA user_version 迁移与备份保留。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use quire_core::AppError;
use rusqlite::Connection;

/// 当前 schema 版本（与 `migrations/0003_v040.sql` 对应）。
pub const LATEST_SCHEMA_VERSION: i32 = 3;

/// 启动时保留的最近真相库副本数量。
pub const BACKUP_KEEP: usize = 3;

/// 真相库：一个写连接 + `Mutex` 串行化（所有写操作由调用方放到 `spawn_blocking`）。
pub struct LibraryDb {
    path: Option<PathBuf>,
    conn: Mutex<Connection>,
}

pub(crate) fn db_err(e: rusqlite::Error) -> AppError {
    AppError::db_error(format!("数据库操作失败：{e}"))
}

pub(crate) fn io_err(e: std::io::Error) -> AppError {
    AppError::io(format!("文件操作失败：{e}"))
}

impl LibraryDb {
    /// 打开（或新建）指定路径的真相库：
    /// - 设置 WAL / 外键 / synchronous=NORMAL；
    /// - 若已有数据文件，先做一次迁移前 / 启动副本，再按需迁移；
    /// - 启动结束后只保留最近 3 份副本。
    pub fn open(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(io_err)?;
            }
        }
        let existed = std::fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false);
        let mut conn = Connection::open(&path).map_err(db_err)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(db_err)?;
        configure(&conn, true)?;

        let current: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(db_err)?;

        if existed || current > 0 {
            // 迁移前（或每次启动）保留一份真相库副本；保留最近 3 份。
            let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
            let tag = if current < LATEST_SCHEMA_VERSION {
                "pre-migrate"
            } else {
                "open"
            };
            backup_file(&path, tag)?;
        }
        if current < LATEST_SCHEMA_VERSION {
            migrate(&mut conn)?;
        }
        prune_backups(&path, BACKUP_KEEP)?;

        Ok(Self {
            path: Some(path),
            conn: Mutex::new(conn),
        })
    }

    /// 内存库：用于单测与不落盘的临时场景。
    pub fn open_in_memory() -> Result<Self, AppError> {
        let mut conn = Connection::open_in_memory().map_err(db_err)?;
        configure(&conn, false)?;
        migrate(&mut conn)?;
        Ok(Self {
            path: None,
            conn: Mutex::new(conn),
        })
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// 以串行方式访问数据库连接。
    pub fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T, AppError>) -> Result<T, AppError> {
        let mut guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }

    /// 当前 schema 版本（诊断 / 测试）。
    pub fn schema_version(&self) -> Result<i32, AppError> {
        self.with_conn(|conn| {
            conn.query_row("PRAGMA user_version", [], |row| row.get(0))
                .map_err(db_err)
        })
    }
}

fn configure(conn: &Connection, on_disk: bool) -> Result<(), AppError> {
    if on_disk {
        // journal_mode 会返回一行结果，必须用 query_row 读取。
        let _mode: String = conn
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
            .map_err(db_err)?;
    }
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;")
        .map_err(db_err)?;
    Ok(())
}

fn migrate(conn: &mut Connection) -> Result<(), AppError> {
    let current: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db_err)?;
    if current < 1 {
        run_v1(conn)?;
    }
    let current: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db_err)?;
    if current < 2 {
        run_v2(conn)?;
    }
    let current: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db_err)?;
    if current < 3 {
        run_v3(conn)?;
    }
    Ok(())
}

fn run_v1(conn: &mut Connection) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    tx.execute_batch(include_str!("migrations/0001_init.sql"))
        .map_err(db_err)?;
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (1, '0001_init', ?1)",
        rusqlite::params![crate::now_iso_utc()],
    )
    .map_err(db_err)?;
    tx.pragma_update(None, "user_version", 1)
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

fn count_table(conn: &Connection, table: &str) -> Result<i64, AppError> {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
        .map_err(db_err)
}

fn run_v2(conn: &mut Connection) -> Result<(), AppError> {
    // 重建 documents / annotations 期间需要临时关闭外键（PRAGMA 不能在事务内切换）。
    conn.execute_batch("PRAGMA foreign_keys=OFF;").map_err(db_err)?;
    let result = run_v2_inner(conn);
    let restore = conn.execute_batch("PRAGMA foreign_keys=ON;").map_err(db_err);
    result?;
    restore?;
    Ok(())
}

fn run_v2_inner(conn: &mut Connection) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    let docs_before = count_table(&tx, "documents")?;
    let anns_before = count_table(&tx, "annotations")?;
    tx.execute_batch(include_str!("migrations/0002_m3.sql"))
        .map_err(db_err)?;
    let docs_after = count_table(&tx, "documents")?;
    let anns_after = count_table(&tx, "annotations")?;
    if docs_before != docs_after || anns_before != anns_after {
        return Err(AppError::db_error(format!(
            "数据库迁移 v2 校验失败：documents {docs_before}->{docs_after}，annotations {anns_before}->{anns_after}"
        )));
    }
    // 外键完整性检查（此时仍在事务内，任何违规都会回滚且不推进 user_version）。
    {
        let mut stmt = tx.prepare("PRAGMA foreign_key_check").map_err(db_err)?;
        let mut rows = stmt.query([]).map_err(db_err)?;
        if let Some(row) = rows.next().map_err(db_err)? {
            let table: String = row.get(0).unwrap_or_else(|_| "unknown".into());
            return Err(AppError::db_error(format!(
                "数据库迁移 v2 外键校验失败：{table}"
            )));
        }
    }
    // 保留单行最新迁移记录（兼容 M2 对 schema_migrations 行数的既有断言）。
    tx.execute("DELETE FROM schema_migrations", [])
        .map_err(db_err)?;
    tx.execute(
        "INSERT INTO schema_migrations(version, name, applied_at) VALUES (2, '0002_m3', ?1)",
        rusqlite::params![crate::now_iso_utc()],
    )
    .map_err(db_err)?;
    tx.pragma_update(None, "user_version", 2)
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

fn run_v3(conn: &mut Connection) -> Result<(), AppError> {
    // 重建 documents 期间临时关闭外键（PRAGMA 不能在事务内切换）。
    conn.execute_batch("PRAGMA foreign_keys=OFF;").map_err(db_err)?;
    let result = run_v3_inner(conn);
    let restore = conn.execute_batch("PRAGMA foreign_keys=ON;").map_err(db_err);
    result?;
    restore?;
    Ok(())
}

fn run_v3_inner(conn: &mut Connection) -> Result<(), AppError> {
    let tx = conn.transaction().map_err(db_err)?;
    let docs_before = count_table(&tx, "documents")?;
    let anns_before = count_table(&tx, "annotations")?;
    let tags_before = count_table(&tx, "doc_tags")?;
    let notes_before = count_table(&tx, "companion_notes")?;
    tx.execute_batch(include_str!("migrations/0003_v040.sql"))
        .map_err(db_err)?;
    let docs_after = count_table(&tx, "documents")?;
    let anns_after = count_table(&tx, "annotations")?;
    let tags_after = count_table(&tx, "doc_tags")?;
    let notes_after = count_table(&tx, "companion_notes")?;
    if docs_before != docs_after
        || anns_before != anns_after
        || tags_before != tags_after
        || notes_before != notes_after
    {
        return Err(AppError::db_error(format!(
            "数据库迁移 v3 校验失败：documents {docs_before}->{docs_after}，annotations {anns_before}->{anns_after}，doc_tags {tags_before}->{tags_after}，companion_notes {notes_before}->{notes_after}"
        )));
    }
    {
        let mut stmt = tx.prepare("PRAGMA foreign_key_check").map_err(db_err)?;
        let mut rows = stmt.query([]).map_err(db_err)?;
        if let Some(row) = rows.next().map_err(db_err)? {
            let table: String = row.get(0).unwrap_or_else(|_| "unknown".into());
            return Err(AppError::db_error(format!(
                "数据库迁移 v3 外键校验失败：{table}"
            )));
        }
    }
    tx.execute("DELETE FROM schema_migrations", [])
        .map_err(db_err)?;
    tx.execute(
        "INSERT INTO schema_migrations(version, name, applied_at) VALUES (3, '0003_v040', ?1)",
        rusqlite::params![crate::now_iso_utc()],
    )
    .map_err(db_err)?;
    tx.pragma_update(None, "user_version", 3)
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}

/* ------------------------------ 备份保留 ------------------------------ */

fn backup_prefix(db_path: &Path) -> String {
    let name = db_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "quire-library.sqlite".to_string());
    format!("{name}.")
}

/// 列出该数据库的全部备份文件，按序号升序返回 `(seq, path)`。
pub fn list_backups(db_path: &Path) -> Vec<(u32, PathBuf)> {
    let Some(dir) = db_path.parent() else {
        return Vec::new();
    };
    let prefix = backup_prefix(db_path);
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(&prefix) else {
            continue;
        };
        // 形如：<db>.<tag>.<seq>.bak
        let Some(stem) = rest.strip_suffix(".bak") else {
            continue;
        };
        let Some((_, seq_str)) = stem.rsplit_once('.') else {
            continue;
        };
        if let Ok(seq) = seq_str.parse::<u32>() {
            out.push((seq, entry.path()));
        }
    }
    out.sort_by_key(|(seq, _)| *seq);
    out
}

/// 复制一份数据库副本，文件名 `<db>.<tag>.<seq>.bak`。
pub fn backup_file(db_path: &Path, tag: &str) -> Result<PathBuf, AppError> {
    let existing = list_backups(db_path);
    let next = existing.last().map(|(s, _)| *s + 1).unwrap_or(1);
    let name = format!("{}{}.{:04}.bak", backup_prefix(db_path), tag, next);
    let target = db_path.with_file_name(name);
    std::fs::copy(db_path, &target).map_err(io_err)?;
    Ok(target)
}

/// 只保留最近的 `keep` 份副本。
pub fn prune_backups(db_path: &Path, keep: usize) -> Result<(), AppError> {
    let all = list_backups(db_path);
    if all.len() <= keep {
        return Ok(());
    }
    let drop_count = all.len() - keep;
    for (_, path) in all.into_iter().take(drop_count) {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}