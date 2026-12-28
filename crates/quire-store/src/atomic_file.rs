//! 最小原子写文件工具：同目录临时文件 + write_all + sync_all + persist。
//! T4 的完整保存流程与导出共用这一套，不重复实现。

use std::io::Write;
use std::path::Path;

use quire_core::AppError;
use tempfile::NamedTempFile;

/// 判断 IO 错误是否为磁盘空间不足。
pub fn is_disk_full(err: &std::io::Error) -> bool {
    if matches!(err.kind(), std::io::ErrorKind::StorageFull) {
        return true;
    }
    // Windows ERROR_DISK_FULL=112 / ERROR_HANDLE_DISK_FULL=39；Linux ENOSPC=28；macOS ENOSPC=28。
    matches!(err.raw_os_error(), Some(112) | Some(39) | Some(28))
}

pub(crate) fn map_write_err(e: std::io::Error, what: &str) -> AppError {
    if is_disk_full(&e) {
        AppError::disk_full(format!("{what}失败：磁盘空间不足"))
    } else {
        AppError::save_failed(format!("{what}失败：{e}"))
    }
}

/// 原子写入 `target`（已存在时替换）。任何失败都不会先删除原文件，临时文件由 `NamedTempFile` 清理。
pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = target.parent().filter(|p| !p.as_os_str().is_empty());
    let parent = parent.unwrap_or_else(|| Path::new("."));
    if !parent.exists() {
        return Err(AppError::io(format!(
            "目标目录不存在：{}",
            parent.display()
        )));
    }
    let mut tmp = NamedTempFile::new_in(parent)
        .map_err(|e| map_write_err(e, "创建临时文件"))?;
    tmp.write_all(bytes)
        .map_err(|e| map_write_err(e, "写入临时文件"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| map_write_err(e, "同步临时文件"))?;
    tmp.persist(target)
        .map_err(|e| map_write_err(e.error, "替换目标文件"))?;
    Ok(())
}

/// 原子写出新文件；目标已存在且未允许覆盖时返回 TARGET_EXISTS。
pub fn atomic_write_checked(
    target: &Path,
    bytes: &[u8],
    overwrite_existing: bool,
) -> Result<(), AppError> {
    if target.exists() && !overwrite_existing {
        return Err(AppError::target_exists(target.display().to_string()));
    }
    atomic_write(target, bytes)
}