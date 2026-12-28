//! 复杂元素扫描：打开会话时扫描 OOXML 包条目，给出覆盖风险 warnings。
//!
//! 规则（与 M2-T6 契约一致，顺序固定）：
//! - `xl/vbaProject.bin` 或 `.xlsm` 扩展名 → `macros`
//! - `xl/pivotTables/` 或 `xl/pivotCache/` → `pivotTables`
//! - `xl/charts/` → `charts`
//! - `xl/embeddings/` → `oleObjects`
//! - 非图表绘图（`xl/drawings/*.xml` 中不含图表引用）、`xl/media/` → `drawings`
//! - 其余未识别 `xl/` 条目 → `unknownParts`

use quire_core::AppError;

use crate::limits::OfficeLimits;
use crate::zip_util::{open_zip, read_entry};

const ORDER: &[&str] = &[
    "macros",
    "pivotTables",
    "charts",
    "oleObjects",
    "drawings",
    "unknownParts",
];

fn entry_names(bytes: &[u8], limits: &OfficeLimits) -> Result<Vec<String>, AppError> {
    let mut archive = open_zip(bytes, limits)?;
    let len = archive.len();
    let mut names = Vec::with_capacity(len);
    for i in 0..len {
        let entry = archive
            .by_index_raw(i)
            .map_err(|e| AppError::parse_failed(format!("读取 zip 目录失败：{e}")))?;
        names.push(entry.name().replace('\\', "/"));
    }
    Ok(names)
}

fn is_known_xl_part(path: &str) -> bool {
    let p = path;
    matches!(
        p,
        "xl/workbook.xml" | "xl/styles.xml" | "xl/sharedStrings.xml" | "xl/calcChain.xml" | "xl/metadata.xml"
    ) || p.starts_with("xl/_rels/")
        || p.starts_with("xl/worksheets/")
        || p.starts_with("xl/theme/")
        || p.starts_with("xl/printerSettings/")
        || p.starts_with("xl/tables/")
        || p.starts_with("xl/comments")
        || p.starts_with("xl/drawings/")
        || p.starts_with("xl/persons/")
        || p.starts_with("xl/threadedComments/")
        || p.starts_with("xl/externalLinks/")
        || p.starts_with("xl/queryTables/")
        || p.starts_with("xl/richData/")
        || p.starts_with("xl/connections")
}

fn classify_drawings(
    bytes: &[u8],
    drawing_xmls: &[String],
    limits: &OfficeLimits,
) -> Result<bool, AppError> {
    if drawing_xmls.is_empty() {
        return Ok(false);
    }
    let mut archive = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    for name in drawing_xmls {
        let Some(xml) = read_entry(&mut archive, name, limits, &mut total_read)? else {
            continue;
        };
        let text = String::from_utf8_lossy(&xml);
        let lower = text.to_ascii_lowercase();
        let has_chart = lower.contains("<c:chart")
            || lower.contains(":chart ")
            || lower.contains("<cx:chart");
        let has_picture_or_shape = lower.contains("<xdr:pic")
            || lower.contains("<xdr:sp")
            || lower.contains("<xdr:grpSp")
            || lower.contains("<xdr:contentPart")
            || lower.contains("<xdr:graphicFrame");
        if !has_chart || has_picture_or_shape {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 扫描包内复杂元素，返回去重后的 warnings 列表（固定顺序）。
pub fn scan_warnings(
    bytes: &[u8],
    is_xlsm: bool,
    limits: &OfficeLimits,
) -> Result<Vec<String>, AppError> {
    let names = entry_names(bytes, limits)?;
    let mut flags = [false; 6];

    if is_xlsm {
        flags[0] = true;
    }
    for name in &names {
        let n = name.as_str();
        if n.eq_ignore_ascii_case("xl/vbaProject.bin") || n.starts_with("xl/vba/") {
            flags[0] = true;
        } else if n.starts_with("xl/pivotTables/") || n.starts_with("xl/pivotCache/") {
            flags[1] = true;
        } else if n.starts_with("xl/charts/") {
            flags[2] = true;
        } else if n.starts_with("xl/embeddings/") {
            flags[3] = true;
        } else if n.starts_with("xl/media/") {
            flags[4] = true;
        } else if n.starts_with("xl/") && !is_known_xl_part(n) {
            // 已知告警类目之外的 xl/ 条目（如未识别的部件）。
            flags[5] = true;
        }
    }

    let drawing_xmls: Vec<String> = names
        .iter()
        .filter(|n| n.starts_with("xl/drawings/") && n.to_ascii_lowercase().ends_with(".xml"))
        .cloned()
        .collect();
    if !flags[4] && classify_drawings(bytes, &drawing_xmls, limits)? {
        flags[4] = true;
    }

    Ok(ORDER
        .iter()
        .zip(flags.iter())
        .filter(|(_, on)| **on)
        .map(|(name, _)| (*name).to_string())
        .collect())
}

/// 将 warnings 列表转为展示文案（前端可自行本地化；后端只在错误信息里用）。
pub fn warnings_text(warnings: &[String]) -> String {
    warnings.join(", ")
}