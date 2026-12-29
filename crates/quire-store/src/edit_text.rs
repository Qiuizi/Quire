//! M2-T4：MD/TXT 编辑底座——编码 / BOM / 换行保留、本地草稿区、备份与原子保存。
//!
//! 红线：后端从不主动写原文件，也不做任何定时保存；只有前台命令显式调用才写。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use encoding_rs::GB18030;
use quire_core::AppError;
use serde::{Deserialize, Serialize};

use crate::atomic_file::{atomic_write, atomic_write_checked, map_write_err};
use crate::fingerprint_hex;

const BACKUP_KEEP: usize = 5;

/// 校验 docKey 必须是 32 位小写十六进制（`^[0-9a-f]{32}$`）。
pub fn validate_doc_key(doc_key: &str) -> Result<(), AppError> {
    if doc_key.len() == 32 && doc_key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(())
    } else {
        Err(AppError::invalid_argument_reason(
            "docKey 必须是 32 位小写十六进制",
            "invalidDocKey",
        ))
    }
}

/// 拼接 drafts 目录下的文件名：先校验 docKey，再断言结果仍在 drafts 目录内（第二道防线）。
fn draft_file_in(dir: &Path, doc_key: &str, ext: &str) -> Result<PathBuf, AppError> {
    validate_doc_key(doc_key)?;
    let p = dir.join(format!("{doc_key}.{ext}"));
    if p.parent() != Some(dir) {
        return Err(AppError::invalid_argument_reason(
            "docKey 必须是 32 位小写十六进制",
            "invalidDocKey",
        ));
    }
    Ok(p)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextForEdit {
    pub doc_key: String,
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub newline: String,
    pub mixed_newlines: bool,
    pub fingerprint: String,
    pub read_only: bool,
    /// 只读原因：replacementChars | largeFile | fileReadOnly（v0.4.0 B3）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only_reason: Option<String>,
    pub had_replacement_chars: bool,
    /// 代码文件语言 ID（M3-T5；仅代码文件返回）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// 代码文件是否超过软阈值（只读分页保护）。
    #[serde(default)]
    pub large_file: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub fingerprint: String,
    pub saved_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    pub draft_cleared: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAsResult {
    pub target_path: String,
    pub fingerprint: String,
    pub doc_key: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub doc_key: String,
    pub content: String,
    pub base_fingerprint: String,
    pub encoding: String,
    pub bom: bool,
    pub newline: String,
    pub updated_at: String,
    pub stale: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftPutResult {
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FingerprintInfo {
    pub fingerprint: String,
    pub size_bytes: u64,
    pub mtime_ms: i64,
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadOnlyInfo {
    pub read_only: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub fingerprint: String,
    pub restored_from: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditSettings {
    pub auto_save_original: bool,
    pub draft_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftMeta {
    doc_key: String,
    canonical_path: String,
    base_fingerprint: String,
    encoding: String,
    bom: bool,
    newline: String,
    updated_at: String,
    content_blake3: String,
}

#[derive(Default)]
struct SelfWrites(Mutex<HashMap<String, (String, String)>>);

static SELF_WRITES: std::sync::OnceLock<SelfWrites> = std::sync::OnceLock::new();

fn self_writes() -> &'static SelfWrites {
    SELF_WRITES.get_or_init(SelfWrites::default)
}

fn path_key(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_ascii_lowercase()
}

/// 登记一次「自身写入」的期望哈希，供文件监听判断 selfWrite。
pub fn record_self_write(path: &Path, doc_key: &str, fingerprint: &str) {
    self_writes()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(path_key(path), (doc_key.to_string(), fingerprint.to_string()));
}

/// 判断某个磁盘哈希是否正是自己刚写入的（命中后消费该记录）。
pub fn take_self_write(path: &Path, doc_key: &str, fingerprint: &str) -> bool {
    let mut guard = self_writes().0.lock().unwrap_or_else(|e| e.into_inner());
    let key = path_key(path);
    match guard.get(&key) {
        Some((k, fp)) if k == doc_key && fp == fingerprint => {
            guard.remove(&key);
            true
        }
        _ => false,
    }
}

/* ------------------------------ 编码与换行 ------------------------------ */

fn normalize_to_lf(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

fn detect_newline(raw: &str) -> (String, bool) {
    let bytes = raw.as_bytes();
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    crlf += 1;
                    i += 2;
                    continue;
                }
                cr += 1;
            }
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let styles = (crlf > 0) as usize + (lf > 0) as usize + (cr > 0) as usize;
    let newline = if crlf >= lf && crlf >= cr && crlf > 0 {
        "crlf"
    } else if cr > lf && cr > 0 {
        "cr"
    } else {
        "lf"
    };
    (newline.to_string(), styles > 1)
}

fn apply_newline(lf_content: &str, newline: &str) -> String {
    match newline {
        "crlf" => lf_content.replace('\n', "\r\n"),
        "cr" => lf_content.replace('\n', "\r"),
        _ => lf_content.to_string(),
    }
}

fn canonical_encoding(raw: &str) -> Result<&'static str, AppError> {
    match raw.to_ascii_uppercase().replace('_', "-").as_str() {
        "UTF-8" | "UTF8" => Ok("UTF-8"),
        "UTF-16LE" => Ok("UTF-16LE"),
        "UTF-16BE" => Ok("UTF-16BE"),
        "GB18030" | "GBK" | "GB2312" => Ok("GB18030"),
        other => Err(AppError::invalid_argument(format!(
            "不支持的文本编码：{other}"
        ))),
    }
}

fn canonical_newline(raw: &str) -> Result<&'static str, AppError> {
    match raw.to_ascii_lowercase().as_str() {
        "lf" => Ok("lf"),
        "crlf" => Ok("crlf"),
        "cr" => Ok("cr"),
        other => Err(AppError::invalid_argument(format!(
            "不支持的换行风格：{other}"
        ))),
    }
}

fn bom_for(encoding: &str, bytes: &[u8]) -> bool {
    match encoding {
        "UTF-8" => bytes.starts_with(&[0xEF, 0xBB, 0xBF]),
        "UTF-16LE" => bytes.starts_with(&[0xFF, 0xFE]),
        "UTF-16BE" => bytes.starts_with(&[0xFE, 0xFF]),
        _ => false,
    }
}

/// 按目标编码 / BOM / 换行把 LF 文本编码为字节。
pub fn encode_text(
    content_lf: &str,
    encoding: &str,
    bom: bool,
    newline: &str,
) -> Result<Vec<u8>, AppError> {
    let enc = canonical_encoding(encoding)?;
    let nl = canonical_newline(newline)?;
    let text = apply_newline(content_lf, nl);
    match enc {
        "UTF-8" => {
            let mut out = Vec::with_capacity(text.len() + 3);
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
            Ok(out)
        }
        "UTF-16LE" | "UTF-16BE" => {
            let mut out = Vec::with_capacity(text.len() * 2 + 2);
            if bom {
                out.extend_from_slice(if enc == "UTF-16LE" {
                    &[0xFF, 0xFE]
                } else {
                    &[0xFE, 0xFF]
                });
            }
            for u in text.encode_utf16() {
                let b = if enc == "UTF-16LE" {
                    u.to_le_bytes()
                } else {
                    u.to_be_bytes()
                };
                out.extend_from_slice(&b);
            }
            Ok(out)
        }
        "GB18030" => {
            // GB18030 对非 BMP 字符（如 emoji）的 4 字节映射在旧版阅读器中兼容性差，
            // 与产品约定一致，视为「无法表示」直接拒绝，不静默替换或扩展编码。
            if text.chars().any(|c| (c as u32) > 0xFFFF) {
                return Err(AppError::EncodingError {
                    message: "当前编码（GB18030）无法表示部分字符，请改用 UTF-8 另存".into(),
                    reason: Some("unmappable".into()),
                });
            }
            let (cow, _encoding, had_errors) = GB18030.encode(&text);
            if had_errors {
                return Err(AppError::EncodingError {
                    message: "当前编码（GB18030）无法表示部分字符，请改用 UTF-8 另存".into(),
                    reason: Some("unmappable".into()),
                });
            }
            Ok(cow.into_owned())
        }
        _ => unreachable!(),
    }
}

fn decode_for_edit(bytes: &[u8]) -> DecodedEdit {
    let decoded = quire_core::decode_text(bytes);
    let (newline, mixed) = detect_newline(&decoded.text);
    DecodedEdit {
        text: normalize_to_lf(&decoded.text),
        encoding: decoded.encoding.clone(),
        bom: bom_for(&decoded.encoding, bytes),
        newline,
        mixed_newlines: mixed,
        had_replacement_chars: decoded.had_replacement_chars,
    }
}

struct DecodedEdit {
    text: String,
    encoding: String,
    bom: bool,
    newline: String,
    mixed_newlines: bool,
    had_replacement_chars: bool,
}

/* ------------------------------ 文件信息 ------------------------------ */

pub fn file_fingerprint(path: &Path) -> FingerprintInfo {
    match std::fs::read(path) {
        Ok(bytes) => {
            let mtime_ms = std::fs::metadata(path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            FingerprintInfo {
                fingerprint: fingerprint_hex(&bytes),
                size_bytes: bytes.len() as u64,
                mtime_ms,
                exists: true,
            }
        }
        Err(_) => FingerprintInfo {
            fingerprint: String::new(),
            size_bytes: 0,
            mtime_ms: 0,
            exists: false,
        },
    }
}

pub fn file_is_readonly(path: &Path) -> ReadOnlyInfo {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let ro = meta.permissions().readonly();
            ReadOnlyInfo {
                read_only: ro,
                reason: if ro { Some("attribute".into()) } else { None },
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => ReadOnlyInfo {
            read_only: true,
            reason: Some("permission".into()),
        },
        Err(_) => ReadOnlyInfo {
            read_only: false,
            reason: None,
        },
    }
}

fn ensure_writable(path: &Path) -> Result<(), AppError> {
    let info = file_is_readonly(path);
    if info.read_only {
        return Err(AppError::read_only("文件为只读，无法写回原件"));
    }
    Ok(())
}

/* ------------------------------ 读取 / 保存 ------------------------------ */

pub fn read_text_for_edit(path: &Path, doc_key: &str) -> Result<TextForEdit, AppError> {
    let bytes = std::fs::read(path)
        .map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let d = decode_for_edit(&bytes);
    Ok(TextForEdit {
        doc_key: doc_key.to_string(),
        text: d.text,
        encoding: d.encoding,
        bom: d.bom,
        newline: d.newline,
        mixed_newlines: d.mixed_newlines,
        fingerprint: fingerprint_hex(&bytes),
        // 含替换字符（U+FFFD）的文件可能丢字节，只读打开，禁止写回原件。
        read_only: file_is_readonly(path).read_only || d.had_replacement_chars,
        read_only_reason: if d.had_replacement_chars {
            Some("replacementChars".into())
        } else if file_is_readonly(path).read_only {
            Some("fileReadOnly".into())
        } else {
            None
        },
        had_replacement_chars: d.had_replacement_chars,
        language: None,
        large_file: false,
    })
}

fn write_temp_checked(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    write_temp_with_fault(path, bytes, false)
}

fn write_temp_with_fault(path: &Path, bytes: &[u8], fail_before_replace: bool) -> Result<(), AppError> {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty());
    let parent = parent.unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| map_write_err(e, "创建临时文件"))?;
    use std::io::Write;
    tmp.write_all(bytes).map_err(|e| map_write_err(e, "写入临时文件"))?;
    if fail_before_replace {
        return Err(AppError::save_failed("故障注入：替换前失败"));
    }
    tmp.as_file().sync_all().map_err(|e| map_write_err(e, "同步临时文件"))?;
    tmp.persist(path).map_err(|e| map_write_err(e.error, "替换目标文件"))?;
    Ok(())
}

fn backup_dir(app_data_dir: &Path, doc_key: &str) -> PathBuf {
    app_data_dir.join("backups").join(doc_key)
}

fn list_backups(app_data_dir: &Path, doc_key: &str) -> Vec<PathBuf> {
    let dir = backup_dir(app_data_dir, doc_key);
    let mut items: Vec<(String, PathBuf)> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.file_name().to_string_lossy().ends_with(".bak"))
                .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
                .collect()
        })
        .unwrap_or_default();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.into_iter().map(|(_, p)| p).collect()
}

fn backup_current(app_data_dir: &Path, doc_key: &str, bytes: &[u8]) -> Result<PathBuf, AppError> {
    let dir = backup_dir(app_data_dir, doc_key);
    std::fs::create_dir_all(&dir).map_err(|e| map_write_err(e, "创建备份目录"))?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut name = format!("{millis:013}-{}.bak", crate::new_id());
    while dir.join(&name).exists() {
        name = format!("{millis:013}-{}.bak", crate::new_id());
    }
    let target = dir.join(&name);
    atomic_write(&target, bytes)?;
    for old in list_backups(app_data_dir, doc_key).into_iter().skip(BACKUP_KEEP) {
        let _ = std::fs::remove_file(old);
    }
    Ok(target)
}

#[allow(dead_code)]
/// 供 M2-T5/T6 覆盖场景复用：把当前原文件字节备份到 backups/<doc_key>/ 并保留最近 5 份。
pub fn backup_current_file(app_data_dir: &Path, doc_key: &str, bytes: &[u8]) -> Result<PathBuf, AppError> {
    backup_current(app_data_dir, doc_key, bytes)
}

fn remove_drafts(app_data_dir: &Path, doc_key: &str) -> bool {
    let dir = app_data_dir.join("drafts");
    let a = dir.join(format!("{doc_key}.draft"));
    let b = dir.join(format!("{doc_key}.json"));
    let had = a.exists() || b.exists();
    let _ = std::fs::remove_file(a);
    let _ = std::fs::remove_file(b);
    had
}

pub fn save_text_document(
    app_data_dir: &Path,
    path: &Path,
    doc_key: &str,
    content: &str,
    encoding: Option<&str>,
    newline: Option<&str>,
    expected_fingerprint: &str,
    mode: Option<&str>,
) -> Result<SaveResult, AppError> {
    let disk = std::fs::read(path).map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
    ensure_writable(path)?;
    let disk_fp = fingerprint_hex(&disk);
    let mode = mode.unwrap_or("normal");
    if mode != "overwriteAfterConflict" && disk_fp != expected_fingerprint {
        return Err(AppError::conflict(disk_fp));
    }
    let opened = decode_for_edit(&disk);
    if opened.had_replacement_chars {
        return Err(AppError::read_only_reason(
            "文件包含无法解码的字符（），已以只读方式打开，可将内容另存为 UTF-8 副本",
            "replacementChars",
        ));
    }
    let target_enc = match encoding {
        Some(e) => canonical_encoding(e)?,
        None => canonical_encoding(&opened.encoding)?,
    };
    let target_nl = match newline {
        Some(n) => canonical_newline(n)?,
        None => opened.newline.as_str(),
    };
    let bom = bom_for(target_enc, &disk);
    let bytes = encode_text(content, target_enc, bom, target_nl)?;
    let backup_path = backup_current(app_data_dir, doc_key, &disk)?;
    write_temp_checked(path, &bytes)?;
    let new_fp = fingerprint_hex(&bytes);
    record_self_write(path, doc_key, &new_fp);
    remove_drafts(app_data_dir, doc_key);
    Ok(SaveResult {
        fingerprint: new_fp,
        saved_at: crate::now_iso_utc(),
        backup_path: Some(backup_path.to_string_lossy().to_string()),
        draft_cleared: true,
    })
}

pub fn save_text_document_as(
    source_path: &Path,
    target_path: &Path,
    content: &str,
    encoding: Option<&str>,
    newline: Option<&str>,
    overwrite_existing: bool,
) -> Result<SaveAsResult, AppError> {
    let src_bytes = std::fs::read(source_path).unwrap_or_default();
    let decoded = decode_for_edit(&src_bytes);
    let target_enc = match encoding {
        Some(e) => canonical_encoding(e)?,
        None => canonical_encoding(&decoded.encoding)?,
    };
    let target_nl = match newline {
        Some(n) => canonical_newline(n)?,
        None => decoded.newline.as_str(),
    };
    let bom = bom_for(target_enc, &src_bytes);
    let bytes = encode_text(content, target_enc, bom, target_nl)?;
    if !target_path.exists() {
        // 确保父目录存在（另存为不主动创建父目录之外的任何东西）
    }
    atomic_write_checked(target_path, &bytes, overwrite_existing)?;
    Ok(SaveAsResult {
        target_path: target_path.to_string_lossy().to_string(),
        fingerprint: fingerprint_hex(&bytes),
        doc_key: crate::new_id(),
    })
}

pub fn restore_backup(
    app_data_dir: &Path,
    path: &Path,
    doc_key: &str,
    expected_fingerprint: &str,
) -> Result<RestoreResult, AppError> {
    let disk = std::fs::read(path).map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
    ensure_writable(path)?;
    let disk_fp = fingerprint_hex(&disk);
    if disk_fp != expected_fingerprint {
        return Err(AppError::conflict(disk_fp));
    }
    let backups = list_backups(app_data_dir, doc_key);
    let latest = backups.into_iter().next().ok_or_else(|| AppError::not_found("没有可用备份"))?;
    let old = std::fs::read(&latest).map_err(|e| AppError::save_failed(format!("读取备份失败：{e}")))?;
    let _ = backup_current(app_data_dir, doc_key, &disk)?;
    write_temp_checked(path, &old)?;
    let new_fp = fingerprint_hex(&old);
    record_self_write(path, doc_key, &new_fp);
    Ok(RestoreResult {
        fingerprint: new_fp,
        restored_from: latest.to_string_lossy().to_string(),
    })
}

/* ------------------------------ 草稿区 ------------------------------ */

pub fn draft_put(
    app_data_dir: &Path,
    doc_key: &str,
    canonical_path: Option<&str>,
    content: &str,
    base_fingerprint: &str,
    encoding: Option<&str>,
    bom: Option<bool>,
    newline: Option<&str>,
) -> Result<DraftPutResult, AppError> {
    let dir = app_data_dir.join("drafts");
    std::fs::create_dir_all(&dir).map_err(|e| map_write_err(e, "创建草稿目录"))?;
    let draft_path = draft_file_in(&dir, doc_key, "draft")?;
    let json_path = draft_file_in(&dir, doc_key, "json")?;
    atomic_write(&draft_path, content.as_bytes())?;
    let updated_at = crate::now_iso_utc();
    let meta = DraftMeta {
        doc_key: doc_key.to_string(),
        canonical_path: canonical_path.unwrap_or("").to_string(),
        base_fingerprint: base_fingerprint.to_string(),
        encoding: encoding.unwrap_or("UTF-8").to_string(),
        bom: bom.unwrap_or(false),
        newline: newline.unwrap_or("lf").to_string(),
        updated_at: updated_at.clone(),
        content_blake3: fingerprint_hex(content.as_bytes()),
    };
    let json = serde_json::to_vec(&meta).map_err(|e| AppError::db_error(format!("草稿元数据序列化失败：{e}")))?;
    atomic_write(&json_path, &json)?;
    Ok(DraftPutResult { updated_at })
}

pub fn draft_get(app_data_dir: &Path, doc_key: &str) -> Result<Option<Draft>, AppError> {
    let dir = app_data_dir.join("drafts");
    let meta_path = draft_file_in(&dir, doc_key, "json")?;
    let content_path = draft_file_in(&dir, doc_key, "draft")?;
    if !meta_path.exists() || !content_path.exists() {
        return Ok(None);
    }
    let meta: DraftMeta = serde_json::from_slice(
        &std::fs::read(&meta_path).map_err(|e| AppError::io(format!("读取草稿元数据失败：{e}")))?,
    )
    .map_err(|e| AppError::db_error(format!("草稿元数据损坏：{e}")))?;
    let content = std::fs::read_to_string(&content_path)
        .map_err(|e| AppError::io(format!("读取草稿失败：{e}")))?;
    let stale = if meta.canonical_path.is_empty() {
        false
    } else {
        let info = file_fingerprint(Path::new(&meta.canonical_path));
        info.exists && info.fingerprint != meta.base_fingerprint
    };
    Ok(Some(Draft {
        doc_key: meta.doc_key,
        content,
        base_fingerprint: meta.base_fingerprint,
        encoding: meta.encoding,
        bom: meta.bom,
        newline: meta.newline,
        updated_at: meta.updated_at,
        stale,
    }))
}

pub fn draft_delete(app_data_dir: &Path, doc_key: &str) -> Result<(), AppError> {
    let dir = app_data_dir.join("drafts");
    let a = draft_file_in(&dir, doc_key, "draft")?;
    let b = draft_file_in(&dir, doc_key, "json")?;
    // 旧实现的 remove_drafts 只用于内部清理，这里显式校验后的路径。
    remove_drafts(app_data_dir, doc_key);
    let _ = (a, b);
    Ok(())
}

/* ------------------------------ 设置 ------------------------------ */

pub fn edit_settings_get(app_data_dir: &Path) -> EditSettings {
    let path = app_data_dir.join("edit-settings.json");
    let mut settings = EditSettings {
        auto_save_original: false,
        draft_enabled: true,
    };
    if let Ok(bytes) = std::fs::read(&path) {
        if let Ok(v) = serde_json::from_slice::<EditSettings>(&bytes) {
            settings.auto_save_original = v.auto_save_original;
        }
    }
    settings.draft_enabled = true;
    settings
}

pub fn edit_settings_set(app_data_dir: &Path, auto_save_original: bool) -> Result<EditSettings, AppError> {
    std::fs::create_dir_all(app_data_dir).map_err(|e| map_write_err(e, "创建数据目录"))?;
    let settings = EditSettings {
        auto_save_original,
        draft_enabled: true,
    };
    let json = serde_json::to_vec(&settings).map_err(|e| AppError::db_error(format!("设置序列化失败：{e}")))?;
    atomic_write(&app_data_dir.join("edit-settings.json"), &json)?;
    Ok(settings)
}

/* ------------------------------ 源目录残留草稿清理（v0.4.0 B3） ------------------------------ */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftResidueItem {
    pub source_path: String,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DraftResidueReport {
    pub migrated: u32,
    pub removed: u32,
    pub skipped: u32,
    pub items: Vec<DraftResidueItem>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResidueManifest {
    items: Vec<DraftResidueItem>,
}

/// 启动时 / 手动命令使用的「是否已完成过一次清理」标记文件路径。
pub fn draft_residue_manifest_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("drafts").join("residue-cleanup.json")
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let s = s.strip_prefix(r"\\?\").unwrap_or(s);
        let s = s.replace('/', "\\");
        if cfg!(windows) { s.to_ascii_lowercase() } else { s }
    };
    norm(a) == norm(b)
}

fn parse_residue_meta(json_path: &Path) -> Option<DraftMeta> {
    let bytes = std::fs::read(json_path).ok()?;
    serde_json::from_slice::<DraftMeta>(&bytes).ok()
}

/// 扫描书库中的 code/markdown/text/html 文档，把旧版写在源文件旁的 `<文件名>.draft` + `<文件名>.json`
/// 迁移到 `drafts/<docKey>.*` 并删除源目录残留；其余保留并在报告里记为 `skipped`。幂等。
pub fn draft_residue_cleanup(
    app_data_dir: &Path,
    library: &crate::LibraryDb,
) -> Result<DraftResidueReport, AppError> {
    let docs: Vec<(String, String)> = library.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT doc_key, canonical_path FROM documents \
                 WHERE kind IN ('code','markdown','text','html') AND canonical_path <> ''",
            )
            .map_err(|e| AppError::db_error(format!("查询待清理文档失败：{e}")))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| AppError::db_error(format!("查询待清理文档失败：{e}")))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::db_error(format!("查询待清理文档失败：{e}")))?;
        Ok(rows)
    })?;

    let drafts_dir = app_data_dir.join("drafts");
    let _ = std::fs::create_dir_all(&drafts_dir);
    let mut report = DraftResidueReport::default();

    for (doc_key, source_path) in docs {
        let src = Path::new(&source_path);
        let (Some(parent), Some(file_name)) = (src.parent(), src.file_name()) else {
            continue;
        };
        let name = file_name.to_string_lossy().to_string();
        let residue_json = parent.join(format!("{name}.json"));
        let residue_draft = parent.join(format!("{name}.draft"));
        let (has_json, has_draft) = (residue_json.is_file(), residue_draft.is_file());
        if !has_json && !has_draft {
            continue;
        }
        let skip = |report: &mut DraftResidueReport| {
            report.skipped += 1;
            report.items.push(DraftResidueItem {
                source_path: source_path.clone(),
                action: "skipped".into(),
            });
        };
        if !has_json || !has_draft {
            skip(&mut report);
            continue;
        }
        let Some(meta) = parse_residue_meta(&residue_json) else {
            skip(&mut report);
            continue;
        };
        let key_matches = same_path(&meta.doc_key, &source_path)
            || same_path(&meta.canonical_path, &source_path);
        if !key_matches {
            skip(&mut report);
            continue;
        }
        let Ok(draft_bytes) = std::fs::read(&residue_draft) else {
            skip(&mut report);
            continue;
        };
        if fingerprint_hex(&draft_bytes) != meta.content_blake3 {
            skip(&mut report);
            continue;
        }
        if validate_doc_key(&doc_key).is_err() {
            skip(&mut report);
            continue;
        }
        let (Ok(target_draft), Ok(target_json)) = (
            draft_file_in(&drafts_dir, &doc_key, "draft"),
            draft_file_in(&drafts_dir, &doc_key, "json"),
        ) else {
            skip(&mut report);
            continue;
        };
        let existing_newer = std::fs::read(&target_json)
            .ok()
            .and_then(|b| serde_json::from_slice::<DraftMeta>(&b).ok())
            .map(|existing| existing.updated_at > meta.updated_at)
            .unwrap_or(false);
        let action = if existing_newer {
            "removed"
        } else {
            let new_meta = DraftMeta {
                doc_key: doc_key.clone(),
                canonical_path: source_path.clone(),
                base_fingerprint: meta.base_fingerprint.clone(),
                encoding: meta.encoding.clone(),
                bom: meta.bom,
                newline: meta.newline.clone(),
                updated_at: meta.updated_at.clone(),
                content_blake3: meta.content_blake3.clone(),
            };
            let json = match serde_json::to_vec(&new_meta) {
                Ok(j) => j,
                Err(_) => {
                    skip(&mut report);
                    continue;
                }
            };
            let write_ok = atomic_write(&target_draft, &draft_bytes).is_ok()
                && atomic_write(&target_json, &json).is_ok();
            let verified = write_ok
                && std::fs::read(&target_draft)
                    .map(|b| b == draft_bytes && fingerprint_hex(&b) == meta.content_blake3)
                    .unwrap_or(false)
                && draft_get(app_data_dir, &doc_key)
                    .ok()
                    .flatten()
                    .map(|d| d.content == String::from_utf8_lossy(&draft_bytes))
                    .unwrap_or(false);
            if !verified {
                let _ = std::fs::remove_file(&target_draft);
                skip(&mut report);
                continue;
            }
            "migrated"
        };
        let removed_json = std::fs::remove_file(&residue_json).is_ok();
        let removed_draft = std::fs::remove_file(&residue_draft).is_ok();
        if !removed_json || !removed_draft {
            // 残留未能完全删除：保留报告，保守记 skipped，下次再试。
            skip(&mut report);
            continue;
        }
        if action == "migrated" {
            report.migrated += 1;
        } else {
            report.removed += 1;
        }
        report.items.push(DraftResidueItem {
            source_path: source_path.clone(),
            action: action.into(),
        });
    }

    // 把本次结果并入清单文件（幂等追加去重）。
    let manifest_path = draft_residue_manifest_path(app_data_dir);
    let mut manifest: ResidueManifest = std::fs::read(&manifest_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    for item in &report.items {
        if !manifest.items.iter().any(|i| i == item) {
            manifest.items.push(item.clone());
        }
    }
    if let Ok(json) = serde_json::to_vec_pretty(&manifest) {
        let _ = atomic_write(&manifest_path, &json);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[allow(dead_code)]
    fn enc_pair() -> [(&'static str, bool); 5] {
        [
            ("UTF-8", false),
            ("UTF-8", true),
            ("UTF-16LE", true),
            ("UTF-16BE", true),
            ("GB18030", false),
        ]
    }

    #[test]
    fn roundtrip_five_encodings_byte_identical() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("app");
        let text = "标题\r\n第二行 hello\r\n第三行";
        for i in 0..5 {
            let (enc, bom, nl) = [
                ("UTF-8", false, "lf"),
                ("UTF-8", true, "crlf"),
                ("UTF-16LE", true, "lf"),
                ("UTF-16BE", true, "crlf"),
                ("GB18030", false, "crlf"),
            ][i];
            let bytes = encode_text(&normalize_to_lf(text), enc, bom, nl).unwrap();
            let path = dir.path().join(format!("f{i}.txt"));
            std::fs::write(&path, &bytes).unwrap();
            let opened = read_text_for_edit(&path, "k").unwrap();
            assert_eq!(opened.encoding, enc);
            assert_eq!(opened.bom, bom);
            assert_eq!(opened.newline, nl);
            let res = save_text_document(&root, &path, "k", &opened.text, None, None, &opened.fingerprint, None).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            assert_eq!(res.fingerprint, fingerprint_hex(&bytes));
            assert!(res.draft_cleared);
        }
    }

    #[test]
    fn gb18030_unmappable_rejected_and_unchanged() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("gb.txt");
        let original = encode_text("中文正常\n", "GB18030", false, "lf").unwrap();
        std::fs::write(&path, &original).unwrap();
        let opened = read_text_for_edit(&path, "k").unwrap();
        let err = save_text_document(dir.path(), &path, "k", "中文😀", None, None, &opened.fingerprint, None).unwrap_err();
        assert!(matches!(err, AppError::EncodingError { .. }));
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[test]
    fn conflict_and_overwrite_after_conflict_backs_up() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "old").unwrap();
        let opened = read_text_for_edit(&path, "k1").unwrap();
        std::fs::write(&path, "external").unwrap();
        let err = save_text_document(dir.path(), &path, "k1", "mine", None, None, &opened.fingerprint, None).unwrap_err();
        match err {
            AppError::Conflict { disk_fingerprint } => assert_eq!(disk_fingerprint, fingerprint_hex(b"external")),
            other => panic!("expected conflict, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "external");
        let res = save_text_document(dir.path(), &path, "k1", "mine", None, None, &opened.fingerprint, Some("overwriteAfterConflict")).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
        let backup = std::fs::read_to_string(res.backup_path.unwrap()).unwrap();
        assert_eq!(backup, "external");
    }

    #[test]
    fn read_only_rejected() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("ro.txt");
        std::fs::write(&path, "abc").unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();
        let opened = read_text_for_edit(&path, "k").unwrap();
        assert!(opened.read_only);
        let err = save_text_document(dir.path(), &path, "k", "x", None, None, &opened.fingerprint, None).unwrap_err();
        // Windows 管理员/特殊 ACL 下 readonly 属性仍由 permissions().readonly() 报告为 true
        assert!(matches!(err, AppError::ReadOnly { .. }), "got {err:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "abc");
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
    }

    #[test]
    fn fault_before_replace_keeps_original() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("f.md");
        std::fs::write(&path, "orig").unwrap();
        let opened = read_text_for_edit(&path, "k").unwrap();
        let err = write_temp_with_fault(&path, b"new", true).unwrap_err();
        assert!(matches!(err, AppError::SaveFailed { .. }));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "orig");
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name() != "f.md")
            .collect();
        assert!(leftovers.is_empty());
        write_temp_with_fault(&path, b"new", false).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
    }

    #[test]
    fn draft_isolation_stale_and_cleared_on_save() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let path = dir.path().join("d.md");
        std::fs::write(&path, "v1").unwrap();
        let opened = read_text_for_edit(&path, "0123456789abcdef0123456789abcdef").unwrap();
        let put = draft_put(&app, "0123456789abcdef0123456789abcdef", Some(path.to_str().unwrap()), "草稿", &opened.fingerprint, None, None, None).unwrap();
        assert!(!put.updated_at.is_empty());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "v1");
        let draft = draft_get(&app, "0123456789abcdef0123456789abcdef").unwrap().unwrap();
        assert_eq!(draft.content, "草稿");
        assert!(!draft.stale);
        std::fs::write(&path, "v2").unwrap();
        assert!(draft_get(&app, "0123456789abcdef0123456789abcdef").unwrap().unwrap().stale);
        let res = save_text_document(&app, &path, "0123456789abcdef0123456789abcdef", "草稿", None, None, &opened.fingerprint, Some("overwriteAfterConflict")).unwrap();
        assert!(res.draft_cleared);
        assert!(draft_get(&app, "0123456789abcdef0123456789abcdef").unwrap().is_none());
        assert!(!path.with_extension("bak").exists());
    }

    #[test]
    fn backups_keep_latest_five_and_restore() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let path = dir.path().join("b.txt");
        std::fs::write(&path, "v0").unwrap();
        let mut fp;
        for i in 1..=7 {
            let cur = read_text_for_edit(&path, "kb").unwrap();
            fp = cur.fingerprint.clone();
            save_text_document(&app, &path, "kb", &format!("v{i}"), None, None, &fp, None).unwrap();
        }
        let count = list_backups(&app, "kb").len();
        assert_eq!(count, BACKUP_KEEP);
        let cur = read_text_for_edit(&path, "kb").unwrap();
        // 最近一份备份应是 v6
        let latest = list_backups(&app, "kb")[0].clone();
        assert_eq!(std::fs::read_to_string(latest).unwrap(), "v6");
        let restored = restore_backup(&app, &path, "kb", &cur.fingerprint).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "v6");
        assert_eq!(restored.fingerprint, fingerprint_hex(b"v6"));
        let err = restore_backup(&app, &path, "missing", "whatever").unwrap_err();
        assert!(matches!(err, AppError::Conflict { .. } | AppError::NotFound { .. }));
    }

    #[test]
    fn self_write_flag_and_external_change() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let path = dir.path().join("s.md");
        std::fs::write(&path, "a").unwrap();
        let opened = read_text_for_edit(&path, "ks").unwrap();
        let res = save_text_document(&app, &path, "ks", "b", None, None, &opened.fingerprint, None).unwrap();
        assert!(take_self_write(&path, "ks", &res.fingerprint));
        assert!(!take_self_write(&path, "ks", &res.fingerprint));
        std::fs::write(&path, "external").unwrap();
        let ext_fp = fingerprint_hex(b"external");
        assert!(!take_self_write(&path, "ks", &ext_fp));
    }

    #[test]
    fn settings_defaults_and_toggle() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let s = edit_settings_get(&app);
        assert!(!s.auto_save_original);
        assert!(s.draft_enabled);
        let s2 = edit_settings_set(&app, true).unwrap();
        assert!(s2.auto_save_original);
        assert!(s2.draft_enabled);
        assert!(edit_settings_get(&app).auto_save_original);
    }

    #[test]
    fn save_as_keeps_original_and_checks_exists() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("o.md");
        let dst = dir.path().join("copy.md");
        std::fs::write(&src, "orig").unwrap();
        let before = fingerprint_hex(&std::fs::read(&src).unwrap());
        let out = save_text_document_as(&src, &dst, "副本\n文本", Some("UTF-8"), Some("crlf"), false).unwrap();
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "副本\r\n文本");
        assert_eq!(fingerprint_hex(&std::fs::read(&src).unwrap()), before);
        assert!(!out.doc_key.is_empty());
        let err = save_text_document_as(&src, &dst, "again", None, None, false).unwrap_err();
        assert!(matches!(err, AppError::TargetExists { .. }));
        save_text_document_as(&src, &dst, "over", None, None, true).unwrap();
    }

    #[test]
    fn invalid_doc_key_rejected_without_writing_files() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let path = dir.path().join("x.md");
        std::fs::write(&path, "x").unwrap();
        let bad_keys = [
            "../evil",
            "0123456789ABCDEF0123456789abcdef",
            "0123456789abcdef",
            "0123456789abcdef0123456789abcdeg",
            "0123456789abcdef0123456789abcdef/../x",
            "",
        ];
        for key in bad_keys {
            let err = draft_put(&app, key, Some(path.to_str().unwrap()), "c", "fp", None, None, None).unwrap_err();
            match err {
                AppError::InvalidArgument { reason, .. } => assert_eq!(reason.as_deref(), Some("invalidDocKey")),
                other => panic!("expected InvalidArgument(invalidDocKey), got {other:?}"),
            }
            let err = draft_get(&app, key).unwrap_err();
            assert!(matches!(err, AppError::InvalidArgument { reason: Some(ref r), .. } if r == "invalidDocKey"));
            let err = draft_delete(&app, key).unwrap_err();
            assert!(matches!(err, AppError::InvalidArgument { reason: Some(ref r), .. } if r == "invalidDocKey"));
        }
        let drafts = app.join("drafts");
        assert!(!drafts.exists() || std::fs::read_dir(&drafts).unwrap().count() == 0);
        assert!(!dir.path().join("evil.draft").exists());
    }

    #[test]
    fn replacement_chars_open_readonly_and_refuse_save() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let path = dir.path().join("bad.txt");
        let original = b"good\xff\xfeend".to_vec();
        std::fs::write(&path, &original).unwrap();
        let opened = read_text_for_edit(&path, "k").unwrap();
        assert!(opened.had_replacement_chars);
        assert!(opened.read_only);
        let err = save_text_document(&app, &path, "k", &opened.text, None, None, &opened.fingerprint, None).unwrap_err();
        match err {
            AppError::ReadOnly { reason, .. } => assert_eq!(reason.as_deref(), Some("replacementChars")),
            other => panic!("expected ReadOnly(replacementChars), got {other:?}"),
        }
        assert_eq!(opened.read_only_reason.as_deref(), Some("replacementChars"));
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(list_backups(&app, "k").is_empty());
    }

    #[test]
    fn residue_cleanup_migrates_removes_skips_and_is_idempotent() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let docs_dir = dir.path().join("docs");
        std::fs::create_dir_all(&docs_dir).unwrap();
        let library = crate::LibraryDb::open(&app.join("quire.db")).unwrap();
        let k_code = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let k_md = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let k_txt = "cccccccccccccccccccccccccccccccc";
        let k_html = "dddddddddddddddddddddddddddddddd";
        let k_clean = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

        let insert = |key: &str, path: &Path, kind: &str| {
            library
                .with_conn(|conn| {
                    conn.execute(
                        "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) \
                         VALUES (?1, ?2, ?3, 0, 0, ?4, NULL, 0, 't', 't')",
                        rusqlite::params![key, path.to_string_lossy(), "h", kind],
                    )
                    .map_err(|e| AppError::db_error(e.to_string()))?;
                    Ok(())
                })
                .unwrap();
        };
        let write_residue = |src: &Path, meta_key: &str, content: &str, updated_at: &str| -> (PathBuf, PathBuf) {
            let name = src.file_name().unwrap().to_string_lossy().to_string();
            let draft_p = src.parent().unwrap().join(format!("{name}.draft"));
            let json_p = src.parent().unwrap().join(format!("{name}.json"));
            std::fs::write(&draft_p, content).unwrap();
            let meta = serde_json::json!({
                "docKey": meta_key,
                "canonicalPath": src.to_string_lossy(),
                "baseFingerprint": "fp",
                "encoding": "UTF-8",
                "bom": false,
                "newline": "lf",
                "updatedAt": updated_at,
                "contentBlake3": fingerprint_hex(content.as_bytes()),
            });
            std::fs::write(&json_p, serde_json::to_vec(&meta).unwrap()).unwrap();
            (draft_p, json_p)
        };

        // 1) 正常迁移
        let a_rs = docs_dir.join("a.rs");
        std::fs::write(&a_rs, "fn main(){}").unwrap();
        insert(k_code, &a_rs, "code");
        let (a_draft, a_json) = write_residue(&a_rs, a_rs.to_str().unwrap(), "草稿代码", "2026-01-01T00:00:00.000Z");

        // 2) 内容哈希不匹配 → skipped 保留
        let b_md = docs_dir.join("b.md");
        std::fs::write(&b_md, "# hi").unwrap();
        insert(k_md, &b_md, "markdown");
        let (b_draft, b_json) = write_residue(&b_md, b_md.to_str().unwrap(), "原文", "2026-01-01T00:00:00.000Z");
        std::fs::write(&b_draft, "被篡改").unwrap();

        // 3) 只有 json，无 draft → skipped 保留
        let c_txt = docs_dir.join("c.txt");
        std::fs::write(&c_txt, "t").unwrap();
        insert(k_txt, &c_txt, "text");
        let c_json = docs_dir.join("c.txt.json");
        std::fs::write(&c_json, b"{}").unwrap();

        // 4) 草稿区已有更新版本 → 仅删除残留（removed），草稿区内容不变
        let d_html = docs_dir.join("d.html");
        std::fs::write(&d_html, "<p>x</p>").unwrap();
        insert(k_html, &d_html, "html");
        let (d_draft_res, d_json_res) = write_residue(&d_html, d_html.to_str().unwrap(), "旧草稿", "2026-01-01T00:00:00.000Z");
        draft_put(&app, k_html, Some(d_html.to_str().unwrap()), "新草稿", "fp", None, None, None).unwrap();

        // 5) 无残留，不产生条目
        let e_rs = docs_dir.join("e.rs");
        std::fs::write(&e_rs, "clean").unwrap();
        insert(k_clean, &e_rs, "code");

        let report = draft_residue_cleanup(&app, &library).unwrap();
        assert_eq!(report.migrated, 1, "{report:?}");
        assert_eq!(report.removed, 1, "{report:?}");
        assert_eq!(report.skipped, 2, "{report:?}");
        assert!(!a_draft.exists() && !a_json.exists());
        assert!(!d_draft_res.exists() && !d_json_res.exists());
        assert!(b_draft.exists() && b_json.exists());
        assert!(c_json.exists());
        assert_eq!(std::fs::read_to_string(&a_draft.with_file_name("a.rs")).unwrap(), "fn main(){}");
        let migrated = draft_get(&app, k_code).unwrap().unwrap();
        assert_eq!(migrated.content, "草稿代码");
        assert_eq!(migrated.doc_key, k_code);
        let kept = draft_get(&app, k_html).unwrap().unwrap();
        assert_eq!(kept.content, "新草稿");
        assert!(draft_residue_manifest_path(&app).exists());

        // 幂等：再次执行不再产生任何变更
        let again = draft_residue_cleanup(&app, &library).unwrap();
        assert_eq!(again.migrated, 0);
        assert_eq!(again.removed, 0);
        // 未被识别/保留的残留仍会被再次报告 skipped，但不会产生新的迁移或删除。
    }

    #[test]
    fn drafts_and_backups_never_touch_source_dir() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let src_dir = dir.path().join("user_docs");
        std::fs::create_dir_all(&src_dir).unwrap();
        let path = src_dir.join("note.txt");
        std::fs::write(&path, "x").unwrap();
        draft_put(&app, "fedcba9876543210fedcba9876543210", Some(path.to_str().unwrap()), "d", "fp", None, None, None).unwrap();
        let before: Vec<_> = std::fs::read_dir(&src_dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(before.len(), 1);
        let opened = read_text_for_edit(&path, "fedcba9876543210fedcba9876543210").unwrap();
        save_text_document(&app, &path, "fedcba9876543210fedcba9876543210", "y", None, None, &opened.fingerprint, None).unwrap();
        let after: Vec<_> = std::fs::read_dir(&src_dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(after.len(), 1);
    }
}