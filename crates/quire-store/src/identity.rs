//! 文档身份识别：Windows 路径规范化 + 移动 / 改名 / 内容变化 / 复制 6 条规则。

use std::path::Path;

use quire_core::AppError;
use rusqlite::{params, Connection, OptionalExtension};

use crate::db::db_err;

/// 把 M1 `DocumentKind` 稳定 id 映射到真相库 schema 的 `kind` 取值。
pub fn schema_kind_from_id(id: &str) -> &'static str {
    match id.trim().to_ascii_lowercase().as_str() {
        "pdf" => "pdf",
        "md" | "markdown" | "mdown" | "mkd" => "markdown",
        "txt" | "text" | "log" => "text",
        "docx" => "docx",
        "pptx" => "pptx",
        "xlsx" => "xlsx",
        "html" | "htm" => "html",
        "epub" => "epub",
        "csv" | "tsv" => "csv",
        "code" => "code",
        _ => "unknown",
    }
}

/// 路径规范化（保留显示大小写）：
/// - 统一分隔符为 `\`（Windows）；
/// - 去掉 `\\?\` 扩展前缀（`\\?\UNC\server\share` → `\\server\share`）；
/// - 去掉末尾多余分隔符（保留盘符根 `D:\` 与 UNC 根）。
#[cfg(windows)]
pub fn normalize_path(raw: &str) -> String {
    let mut s = raw.trim().replace('/', "\\");
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        s = format!(r"\\{rest}");
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        s = rest.to_string();
    }
    // 折叠重复分隔符（保留开头的 UNC 双反斜杠）。
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch == '\\' {
            let is_unc_head = out.is_empty() && bytes.get(i + 1) == Some(&b'\\');
            if is_unc_head {
                out.push_str(r"\\");
                i += 2;
                while i < bytes.len() && bytes[i] == b'\\' {
                    i += 1;
                }
                continue;
            }
            if !out.ends_with('\\') {
                out.push('\\');
            }
        } else if ch.is_ascii() {
            out.push(ch);
        } else {
            // 非 ASCII 字节按 UTF-8 原样复制。
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i] & 0xC0) == 0x80 {
                i += 1;
            }
            out.push_str(&s[start..i]);
            continue;
        }
        i += 1;
    }
    while out.len() > 3
        && out.ends_with('\\')
        && !(out.len() == 3 && out.as_bytes()[1] == b':')
    {
        out.pop();
    }
    out
}

#[cfg(not(windows))]
pub fn normalize_path(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

/// 比较用的路径键（Windows 大小写不敏感）。
pub fn path_key(raw: &str) -> String {
    let normalized = normalize_path(raw);
    #[cfg(windows)]
    {
        normalized.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        normalized
    }
}

/// 两条路径是否指向同一位置（大小写 / 前缀 / 分隔符规范化后比较）。
pub fn same_path(a: &str, b: &str) -> bool {
    path_key(a) == path_key(b)
}

/// 真相库 `documents` 表的一行。
#[derive(Debug, Clone, PartialEq)]
pub struct DocumentRow {
    pub doc_key: String,
    pub canonical_path: String,
    pub blake3_hash: String,
    pub size_bytes: u64,
    pub mtime_ns: i64,
    pub kind: String,
    pub title: Option<String>,
    pub missing: bool,
    pub first_seen_at: String,
    pub last_opened_at: String,
    pub starred: bool,
    pub starred_at: Option<String>,
    pub language: Option<String>,
}

const DOC_COLS: &str = "doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at, starred, starred_at, language";

fn row_to_doc(row: &rusqlite::Row<'_>) -> rusqlite::Result<DocumentRow> {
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
}

pub struct ResolveInput<'a> {
    pub canonical_path: &'a str,
    pub kind: &'a str,
    pub blake3_hash: &'a str,
    pub size_bytes: u64,
    pub mtime_ns: i64,
    pub title: Option<&'a str>,
    pub now: &'a str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolveOutcome {
    pub doc_key: String,
    pub kind: String,
    pub canonical_path: String,
    pub fingerprint: String,
    pub relocated_from: Option<String>,
    /// 路径命中但内容哈希变化（需要对该文档批注执行重新锚定）。
    pub content_changed: bool,
    pub created: bool,
    pub previous_hash: Option<String>,
}

pub fn find_by_path(conn: &Connection, canonical_path: &str) -> Result<Option<DocumentRow>, AppError> {
    let normalized = normalize_path(canonical_path);
    // 先按规范化路径精确匹配，避免 O(N) 扫描；索引命中失败再走兼容 path_key 的兜底扫描。
    let exact: Option<DocumentRow> = conn
        .query_row(
            &format!("SELECT {DOC_COLS} FROM documents WHERE canonical_path = ?1 COLLATE NOCASE"),
            params![normalized],
            row_to_doc,
        )
        .optional()
        .map_err(db_err)?;
    if exact.is_some() {
        return Ok(exact);
    }
    let exact: Option<DocumentRow> = conn
        .query_row(
            &format!("SELECT {DOC_COLS} FROM documents WHERE canonical_path = ?1 COLLATE NOCASE"),
            params![canonical_path],
            row_to_doc,
        )
        .optional()
        .map_err(db_err)?;
    if exact.is_some() {
        return Ok(exact);
    }
    let key = path_key(canonical_path);
    let mut stmt = conn
        .prepare(&format!("SELECT {DOC_COLS} FROM documents"))
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], row_to_doc)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows.into_iter().find(|d| path_key(&d.canonical_path) == key))
}

fn find_by_hash(conn: &Connection, hash: &str) -> Result<Vec<DocumentRow>, AppError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {DOC_COLS} FROM documents WHERE blake3_hash = ?1 ORDER BY last_opened_at DESC, doc_key ASC"
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![hash], row_to_doc)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

fn remember_path(conn: &Connection, doc_key: &str, path: &str, now: &str) -> Result<(), AppError> {
    conn.execute(
        "INSERT OR IGNORE INTO document_paths(doc_key, canonical_path, seen_at) VALUES (?1, ?2, ?3)",
        params![doc_key, path, now],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按方案 1.2 节的 6 条规则解析文档身份（新文档 / 同路径 / 同路径内容变化 / 移动改名 / 复制）。
pub fn resolve_document(
    conn: &mut Connection,
    input: &ResolveInput<'_>,
) -> Result<ResolveOutcome, AppError> {
    let path = normalize_path(input.canonical_path);
    let tx = conn.transaction().map_err(db_err)?;

    // 规则 1 & 2：路径命中。
    if let Some(doc) = find_by_path(&tx, &path)? {
        let same_hash = doc.blake3_hash == input.blake3_hash;
        tx.execute(
            "UPDATE documents SET canonical_path = ?1, blake3_hash = ?2, size_bytes = ?3, mtime_ns = ?4, kind = ?5, title = COALESCE(?6, title), missing = 0, last_opened_at = ?7 WHERE doc_key = ?8",
            params![
                path,
                input.blake3_hash,
                input.size_bytes as i64,
                input.mtime_ns,
                input.kind,
                input.title,
                input.now,
                doc.doc_key
            ],
        )
        .map_err(db_err)?;
        remember_path(&tx, &doc.doc_key, &path, input.now)?;
        tx.commit().map_err(db_err)?;
        return Ok(ResolveOutcome {
            doc_key: doc.doc_key,
            kind: input.kind.to_string(),
            canonical_path: path,
            fingerprint: input.blake3_hash.to_string(),
            relocated_from: None,
            content_changed: !same_hash,
            created: false,
            previous_hash: if same_hash { None } else { Some(doc.blake3_hash) },
        });
    }

    // 规则 3 & 4：路径未命中，按哈希匹配。
    if let Some(candidates) = find_by_hash(&tx, input.blake3_hash).ok() {
        // 规则 3：命中「missing 或原路径已不存在」的文档 → 判定移动 / 改名。
        if let Some(moved) = candidates
            .iter()
            .find(|d| d.missing || !Path::new(&d.canonical_path).exists())
        {
            let old_path = moved.canonical_path.clone();
            tx.execute(
                "UPDATE documents SET canonical_path = ?1, kind = ?2, size_bytes = ?3, mtime_ns = ?4, title = COALESCE(?5, title), missing = 0, last_opened_at = ?6 WHERE doc_key = ?7",
                params![
                    path,
                    input.kind,
                    input.size_bytes as i64,
                    input.mtime_ns,
                    input.title,
                    input.now,
                    moved.doc_key
                ],
            )
            .map_err(db_err)?;
            remember_path(&tx, &moved.doc_key, &old_path, input.now)?;
            remember_path(&tx, &moved.doc_key, &path, input.now)?;
            tx.commit().map_err(db_err)?;
            return Ok(ResolveOutcome {
                doc_key: moved.doc_key.clone(),
                kind: input.kind.to_string(),
                canonical_path: path,
                fingerprint: input.blake3_hash.to_string(),
                relocated_from: Some(old_path),
                content_changed: false,
                created: false,
                previous_hash: None,
            });
        }
        // 规则 4：哈希命中且原路径仍存在 → 副本，落入规则 5 新建。
    }

    // 规则 5：都未命中 → 新建 doc_key。
    let doc_key = crate::new_id();
    tx.execute(
        "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?8)",
        params![
            doc_key,
            path,
            input.blake3_hash,
            input.size_bytes as i64,
            input.mtime_ns,
            input.kind,
            input.title,
            input.now
        ],
    )
    .map_err(db_err)?;
    remember_path(&tx, &doc_key, &path, input.now)?;
    tx.commit().map_err(db_err)?;
    Ok(ResolveOutcome {
        doc_key,
        kind: input.kind.to_string(),
        canonical_path: path,
        fingerprint: input.blake3_hash.to_string(),
        relocated_from: None,
        content_changed: false,
        created: true,
        previous_hash: None,
    })
}

pub fn get_document(conn: &Connection, doc_key: &str) -> Result<DocumentRow, AppError> {
    conn.query_row(
        &format!("SELECT {DOC_COLS} FROM documents WHERE doc_key = ?1"),
        params![doc_key],
        row_to_doc,
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found(format!("找不到文档记录：{doc_key}")))
}

pub fn find_document(conn: &Connection, doc_key: &str) -> Result<Option<DocumentRow>, AppError> {
    conn.query_row(
        &format!("SELECT {DOC_COLS} FROM documents WHERE doc_key = ?1"),
        params![doc_key],
        row_to_doc,
    )
    .optional()
    .map_err(db_err)
}

/// 文件暂时找不到时只把 missing 置 1，不删批注。
pub fn mark_missing(conn: &Connection, doc_key: &str) -> Result<(), AppError> {
    let n = conn
        .execute(
            "UPDATE documents SET missing = 1 WHERE doc_key = ?1",
            params![doc_key],
        )
        .map_err(db_err)?;
    if n == 0 {
        return Err(AppError::not_found(format!("找不到文档记录：{doc_key}")));
    }
    Ok(())
}

pub fn list_documents(conn: &Connection) -> Result<Vec<DocumentRow>, AppError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {DOC_COLS} FROM documents ORDER BY last_opened_at DESC, doc_key ASC"
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], row_to_doc)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

pub fn recent_documents(conn: &Connection, limit: u32) -> Result<Vec<DocumentRow>, AppError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {DOC_COLS} FROM documents ORDER BY last_opened_at DESC, doc_key ASC LIMIT ?1"
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![limit as i64], row_to_doc)
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(rows)
}

pub fn title_from_path(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            Path::new(path)
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.to_string())
        })
}

pub fn file_name_from_path(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}