//! zip 安全读取与 XML 通用工具：条目数 / 单条目 / 总量 / 压缩比上限，防止 zip 炸弹。

use std::io::{Cursor, Read};

use quire_core::AppError;
use quick_xml::events::BytesStart;
use quick_xml::Reader;
use zip::ZipArchive;

use crate::limits::OfficeLimits;

pub type OfficeZip<'a> = ZipArchive<Cursor<&'a [u8]>>;

/// 打开 zip 并做条数 / 声明大小 / 压缩比预检。
pub fn open_zip<'a>(bytes: &'a [u8], limits: &OfficeLimits) -> Result<OfficeZip<'a>, AppError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|e| {
        AppError::parse_failed(format!("Office 文件不是有效的 zip 容器：{e}"))
    })?;
    let len = archive.len();
    if len > limits.max_entries {
        return Err(AppError::budget_exceeded(len as u64, limits.max_entries as u64));
    }
    let mut declared_total: u64 = 0;
    for i in 0..len {
        let entry = archive.by_index_raw(i).map_err(|e| {
            AppError::parse_failed(format!("读取 zip 目录失败：{e}"))
        })?;
        let declared = entry.size();
        let compressed = entry.compressed_size();
        if declared > limits.max_entry_uncompressed {
            return Err(AppError::budget_exceeded(
                declared,
                limits.max_entry_uncompressed,
            ));
        }
        if compressed > 0
            && declared > compressed.saturating_mul(limits.max_compression_ratio)
        {
            return Err(AppError::budget_exceeded(
                declared,
                compressed.saturating_mul(limits.max_compression_ratio),
            ));
        }
        declared_total = declared_total.saturating_add(declared);
        if declared_total > limits.max_total_uncompressed {
            return Err(AppError::budget_exceeded(
                declared_total,
                limits.max_total_uncompressed,
            ));
        }
    }
    Ok(archive)
}

/// 读取一个 zip 条目；不存在返回 Ok(None)；超限返回 BUDGET_EXCEEDED。
/// `total_read` 跨多次调用累计实际解压字节数。
pub fn read_entry(
    archive: &mut OfficeZip<'_>,
    name: &str,
    limits: &OfficeLimits,
    total_read: &mut u64,
) -> Result<Option<Vec<u8>>, AppError> {
    let mut entry = match archive.by_name(name) {
        Ok(e) => e,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(e) => return Err(AppError::parse_failed(format!("读取 zip 条目 {name} 失败：{e}"))),
    };
    let declared = entry.size();
    let compressed = entry.compressed_size();
    if declared > limits.max_entry_uncompressed {
        return Err(AppError::budget_exceeded(
            declared,
            limits.max_entry_uncompressed,
        ));
    }
    let remaining_total = limits
        .max_total_uncompressed
        .saturating_sub(*total_read);
    let cap = limits.max_entry_uncompressed.min(remaining_total);
    let mut buf = Vec::new();
    entry
        .by_ref()
        .take(cap.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| AppError::parse_failed(format!("解压 zip 条目 {name} 失败：{e}")))?;
    let actual = buf.len() as u64;
    if actual > cap {
        return Err(AppError::budget_exceeded(
            actual,
            cap.max(1),
        ));
    }
    if compressed > 0 && actual > compressed.saturating_mul(limits.max_compression_ratio) {
        return Err(AppError::budget_exceeded(
            actual,
            compressed.saturating_mul(limits.max_compression_ratio),
        ));
    }
    *total_read += actual;
    if *total_read > limits.max_total_uncompressed {
        return Err(AppError::budget_exceeded(
            *total_read,
            limits.max_total_uncompressed,
        ));
    }
    // 压缩包实际大小可能比声明大，重新校验单条目。
    if actual > limits.max_entry_uncompressed {
        return Err(AppError::budget_exceeded(
            actual,
            limits.max_entry_uncompressed,
        ));
    }
    Ok(Some(buf))
}

/* ------------------------------ XML 工具 ------------------------------ */

pub fn xml_reader(xml: &[u8]) -> Reader<&[u8]> {
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().trim_text(false);
    reader
}

pub fn check_depth(depth: usize, limits: &OfficeLimits) -> Result<(), AppError> {
    if depth > limits.max_xml_depth {
        Err(AppError::budget_exceeded(
            depth as u64,
            limits.max_xml_depth as u64,
        ))
    } else {
        Ok(())
    }
}

pub fn xml_err(e: quick_xml::Error) -> AppError {
    AppError::parse_failed(format!("XML 解析失败：{e}"))
}

/// 解码文本节点（含实体反转义与 XML 1.0 换行归一化）。
pub fn text_content(t: &quick_xml::events::BytesText<'_>) -> Result<String, AppError> {
    t.xml10_content()
        .map(|c| c.into_owned())
        .map_err(|e| AppError::parse_failed(format!("XML 文本解码失败：{e}")))
}

/// 按完整属性名（区分前缀，如 `r:id`）取属性值。
pub fn attr_raw(e: &BytesStart<'_>, raw_name: &[u8]) -> Option<String> {
    for a in e.attributes().flatten() {
        if a.key.as_ref() == raw_name {
            return a.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

/// 取任意命名空间下第一个本地名匹配的属性（如 `name` / `val` / `id`）。
pub fn attr_val_ci_ok(e: &BytesStart<'_>, local: &[u8]) -> Option<String> {
    for a in e.attributes().flatten() {
        if a.key.local_name().as_ref() == local {
            return a.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

