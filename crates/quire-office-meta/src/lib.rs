//! 纯 Rust Office 只读元数据 / 文本抽取（DOCX / PPTX / XLSX）。
//!
//! - 所有解析都在内存中进行，只读字节，不写回任何 Office 文件。
//! - zip 条目数 / 单条目大小 / 总解压大小 / 压缩比与 XML 深度均有上限（见 [`limits::OfficeLimits`]），
//!   超限返回 `BUDGET_EXCEEDED`；损坏容器或 XML 返回 `PARSE_FAILED`。

pub mod docx;
pub mod docx_edit;
pub mod epub;
pub mod html_preview;
pub mod limits;
pub mod markdown_export;
pub mod outline;
pub mod pptx;
pub mod xlsx;
pub mod xlsx_edit;
pub mod zip_util;

use quire_core::AppError;

pub use docx::{docx_outline, extract_docx, DocxExtract};
pub use limits::OfficeLimits;
pub use outline::{
    DocumentOutline, FrozenPane, OfficeTextUnit, OutlineItem, SheetInfo, SlideItem,
};
pub use pptx::{extract_pptx, pptx_outline, PptxExtract};
pub use xlsx::{extract_xlsx, xlsx_outline, XlsxExtract};

/// 抽取器版本：当抽取逻辑变化导致旧索引结果过时，递增它使索引按 (blake3, version) 失效重建。
pub const EXTRACTOR_VERSION: u32 = 1;

fn normalize_kind(kind: &str) -> String {
    kind.trim().trim_start_matches('.').to_ascii_lowercase()
}

/// 统一大纲抽取入口：`kind` 为 `docx` / `pptx` / `xlsx`（忽略大小写与点）。
pub fn extract_outline(
    bytes: &[u8],
    kind: &str,
    limits: &OfficeLimits,
) -> Result<DocumentOutline, AppError> {
    match normalize_kind(kind).as_str() {
        "docx" => Ok(docx_outline(extract_docx(bytes, limits)?)),
        "pptx" => Ok(pptx_outline(extract_pptx(bytes, limits)?)),
        "xlsx" => Ok(xlsx_outline(extract_xlsx(bytes, limits)?)),
        other => Err(AppError::invalid_argument(format!(
            "不支持的 Office 文档类型：{other}"
        ))),
    }
}

/// 统一纯文本单元抽取入口（供全文索引与重新锚定使用）。
pub fn extract_office_text(
    bytes: &[u8],
    kind: &str,
    limits: &OfficeLimits,
) -> Result<Vec<OfficeTextUnit>, AppError> {
    match normalize_kind(kind).as_str() {
        "docx" => Ok(extract_docx(bytes, limits)?.units),
        "pptx" => Ok(extract_pptx(bytes, limits)?.units),
        "xlsx" => Ok(extract_xlsx(bytes, limits)?.units),
        other => Err(AppError::invalid_argument(format!(
            "不支持的 Office 文档类型：{other}"
        ))),
    }
}

/// 一次性取出纯文本单元与是否截断（索引构建关心 truncated 以便记录日志）。
pub fn extract_office_text_with_truncation(
    bytes: &[u8],
    kind: &str,
    limits: &OfficeLimits,
) -> Result<(Vec<OfficeTextUnit>, bool), AppError> {
    match normalize_kind(kind).as_str() {
        "docx" => {
            let e = extract_docx(bytes, limits)?;
            Ok((e.units, e.truncated))
        }
        "pptx" => {
            let e = extract_pptx(bytes, limits)?;
            Ok((e.units, e.truncated))
        }
        "xlsx" => {
            let e = extract_xlsx(bytes, limits)?;
            Ok((e.units, e.truncated))
        }
        other => Err(AppError::invalid_argument(format!(
            "不支持的 Office 文档类型：{other}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extractor_version_is_positive() {
        assert!(EXTRACTOR_VERSION >= 1);
    }

    #[test]
    fn unknown_kind_is_invalid_argument() {
        let limits = OfficeLimits::default();
        let err = extract_outline(b"anything", "pdf", &limits).unwrap_err();
        assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);
    }
}