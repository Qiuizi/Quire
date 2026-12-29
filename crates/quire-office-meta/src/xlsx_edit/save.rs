//! 安全写回：另存为默认路径，覆盖需指纹校验 + 备份 + 原子替换；写前统一安全门。
//!
//! 安全门顺序：同目录临时文件 → 写模型 → flush + sync_all → zip 完整性 → calamine 回读校验 →
//! persist 原子替换（覆盖前先备份原文件到 `<app_data_dir>/backups/<doc_key>/`，保留最近 5 份）。

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use quire_core::AppError;
use tempfile::NamedTempFile;

use crate::limits::OfficeLimits;
use crate::xlsx_edit::scan::warnings_text;
use crate::xlsx_edit::session::{Session, XlsxEditStore};
use crate::xlsx_edit::validate::validate_written;
use crate::xlsx_edit::{fingerprint_hex, same_path, XlsxSaveResult};

const BACKUP_KEEP: usize = 5;

fn is_disk_full(err: &std::io::Error) -> bool {
    matches!(err.kind(), std::io::ErrorKind::StorageFull)
        || matches!(err.raw_os_error(), Some(112) | Some(39) | Some(28))
}

fn map_io_err(e: std::io::Error, what: &str) -> AppError {
    if is_disk_full(&e) {
        AppError::disk_full(format!("{what}失败：磁盘空间不足"))
    } else {
        AppError::save_failed(format!("{what}失败：{e}"))
    }
}

fn write_validated_temp_impl<F>(
    session: &mut Session,
    dir: &Path,
    limits: &OfficeLimits,
    after_write: F,
) -> Result<(NamedTempFile, Vec<u8>), AppError>
where
    F: FnOnce(&Path),
{
    crate::xlsx_edit::recalc::sync_recalc_to_book(session);
    let mut tmp = NamedTempFile::new_in(dir).map_err(|e| map_io_err(e, "创建临时文件"))?;
    {
        let file = tmp.as_file_mut();
        umya_spreadsheet::writer::xlsx::write_writer(&session.book, &mut *file)
            .map_err(|e| AppError::save_failed(format!("写出 XLSX 失败：{e}")))?;
        file.flush().map_err(|e| map_io_err(e, "刷新临时文件"))?;
        file.sync_all().map_err(|e| map_io_err(e, "同步临时文件"))?;
    }
    after_write(tmp.path());
    validate_written(
        tmp.path(),
        &session.book,
        &session.modified,
        &session.baseline_samples,
        limits,
    )?;
    let bytes = std::fs::read(tmp.path())
        .map_err(|e| AppError::save_failed(format!("读取写出的临时文件失败：{e}")))?;
    Ok((tmp, bytes))
}

fn write_validated_temp(
    session: &mut Session,
    dir: &Path,
    limits: &OfficeLimits,
) -> Result<(NamedTempFile, Vec<u8>), AppError> {
    write_validated_temp_impl(session, dir, limits, |_| {})
}

fn backup_dir(app_data_dir: &Path, doc_key: &str) -> PathBuf {
    app_data_dir.join("backups").join(doc_key)
}

fn list_backups(dir: &Path) -> Vec<PathBuf> {
    let mut items: Vec<(String, PathBuf)> = std::fs::read_dir(dir)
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
    std::fs::create_dir_all(&dir).map_err(|e| map_io_err(e, "创建备份目录"))?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut name = String::new();
    for attempt in 0..100u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let candidate = format!(
            "{millis:013}-{:x}{:x}{attempt:x}.bak",
            std::process::id(),
            nanos & 0xffff_ffff
        );
        if !dir.join(&candidate).exists() {
            name = candidate;
            break;
        }
    }
    if name.is_empty() {
        return Err(AppError::save_failed("无法生成备份文件名"));
    }
    let target = dir.join(name);
    let mut tmp = NamedTempFile::new_in(&dir).map_err(|e| map_io_err(e, "创建备份临时文件"))?;
    tmp.write_all(bytes)
        .map_err(|e| map_io_err(e, "写入备份文件"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| map_io_err(e, "同步备份文件"))?;
    tmp.persist(&target)
        .map_err(|e| map_io_err(e.error, "保存备份文件"))?;
    for old in list_backups(&dir).into_iter().skip(BACKUP_KEEP) {
        let _ = std::fs::remove_file(old);
    }
    Ok(target)
}

/// 另存为新文件（原文件保持不变）。目标等于原文件 → INVALID_ARGUMENT。
pub fn save_as(
    store: &XlsxEditStore,
    session_id: &str,
    target_path: &Path,
    overwrite_existing: bool,
    limits: &OfficeLimits,
) -> Result<XlsxSaveResult, AppError> {
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;
    if target_path.as_os_str().is_empty() {
        return Err(AppError::invalid_argument("目标路径为空"));
    }
    if same_path(&session.source_path, target_path) {
        return Err(AppError::invalid_argument(
            "另存为目标不能是原文件，覆盖原件请使用覆盖确认",
        ));
    }
    let parent = target_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.exists() {
        return Err(AppError::not_found(format!(
            "目标目录不存在：{}",
            parent.display()
        )));
    }
    if target_path.exists() && !overwrite_existing {
        return Err(AppError::target_exists(target_path.display().to_string()));
    }

    let (tmp, bytes) = write_validated_temp(session, parent, limits)?;
    let fp = fingerprint_hex(&bytes);
    tmp.persist(target_path)
        .map_err(|e| map_io_err(e.error, "保存目标文件"))?;
    session.dirty = false;
    Ok(XlsxSaveResult {
        target_path: target_path.display().to_string(),
        fingerprint: fp,
        backup_path: None,
        validated: true,
        warnings: session.warnings.clone(),
    })
}

/// 覆盖原件：仅二次确认后调用；.xlsm 一律拒绝，有 warnings 需 acknowledge_warnings。
pub fn overwrite(
    store: &XlsxEditStore,
    session_id: &str,
    expected_fingerprint: &str,
    acknowledge_warnings: bool,
    app_data_dir: &Path,
    limits: &OfficeLimits,
) -> Result<XlsxSaveResult, AppError> {
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;

    if session.is_xlsm {
        return Err(AppError::xlsx_feature_risk(
            "含宏的 .xlsm 工作簿禁止覆盖原件，请另存为新的 .xlsx",
            session.warnings.clone(),
        ));
    }
    if !session.warnings.is_empty() && !acknowledge_warnings {
        return Err(AppError::xlsx_feature_risk(
            format!(
                "覆盖会丢失或改动工作簿中的复杂元素（{}），请确认或另存为新文件",
                warnings_text(&session.warnings)
            ),
            session.warnings.clone(),
        ));
    }

    match std::fs::metadata(&session.source_path) {
        Ok(meta) if meta.permissions().readonly() => {
            return Err(AppError::read_only("文件为只读，无法覆盖原件"));
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(AppError::read_only("没有写入权限，无法覆盖原件"));
        }
        Err(e) => {
            return Err(AppError::save_failed(format!(
                "无法读取原文件信息：{e}"
            )));
        }
        _ => {}
    }

    let disk = std::fs::read(&session.source_path)
        .map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
    let disk_fp = fingerprint_hex(&disk);
    if disk_fp != expected_fingerprint {
        return Err(AppError::conflict(disk_fp));
    }

    let parent_owned = session
        .source_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .to_path_buf();
    let parent = parent_owned.as_path();
    let (tmp, bytes) = write_validated_temp(session, parent, limits)?;
    let new_fp = fingerprint_hex(&bytes);
    let backup_path = backup_current(app_data_dir, &session.doc_key, &disk)?;
    tmp.persist(&session.source_path)
        .map_err(|e| map_io_err(e.error, "替换原文件"))?;
    session.fingerprint = new_fp.clone();
    session.dirty = false;

    Ok(XlsxSaveResult {
        target_path: session.source_path.display().to_string(),
        fingerprint: new_fp,
        backup_path: Some(backup_path.display().to_string()),
        validated: true,
        warnings: session.warnings.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validation_failure_leaves_no_temp_file() {
        // 构造最小 umya 工作簿并直接拉起写前安全门：篡改临时文件后必须返回 XLSX_VALIDATION_FAILED。
        let dir = tempfile::tempdir().unwrap();
        let mut book = umya_spreadsheet::new_file();
        book.sheet_mut(0).unwrap().cell_mut("A1").set_value_string("v");
        let mut buf = std::io::Cursor::new(Vec::new());
        umya_spreadsheet::writer::xlsx::write_writer(&book, &mut buf).unwrap();
        let bytes = buf.into_inner();
        let store = XlsxEditStore::new();
        let path = dir.path().join("t.xlsx");
        std::fs::write(&path, &bytes).unwrap();
        let session_dto = store
            .open("doc", &path, &bytes, &OfficeLimits::default())
            .unwrap();
        let mut inner = store.lock();
        let session = inner.sessions.get_mut(&session_dto.session_id).unwrap();
        let target_dir = dir.path().join("out");
        std::fs::create_dir_all(&target_dir).unwrap();
        let err = write_validated_temp_impl(session, &target_dir, &OfficeLimits::default(), |p| {
            std::fs::write(p, b"corrupted").unwrap();
        })
        .unwrap_err();
        assert_eq!(err.code(), quire_core::ErrorCode::XlsxValidationFailed);
        let leftovers: Vec<_> = std::fs::read_dir(&target_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(leftovers.is_empty(), "校验失败后不应残留临时文件");
    }
}