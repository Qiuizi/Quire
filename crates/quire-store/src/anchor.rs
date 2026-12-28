//! 跨格式锚点模型（对外 JSON 一律 camelCase，带 `kind` 判别字段）与校验、排序键。

use quire_core::AppError;
use serde::{Deserialize, Serialize};

/// 七种锚点（M2 五种 + M3 EPUB / CSV）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Anchor {
    /// PDF：page 1 基；rects 为 [x, y, w, h] 归一化 0..1，原点左上。
    Pdf {
        page: u32,
        #[serde(default)]
        rects: Vec<[f64; 4]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text_start: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text_end: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rotation: Option<u16>,
    },
    /// Markdown / TXT：行列从 1 开始，col 与 char 偏移按 Unicode 标量值计数。
    Text {
        line_start: u32,
        col_start: u32,
        line_end: u32,
        col_end: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_start: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_end: Option<u32>,
        #[serde(default = "default_basis")]
        basis: String,
    },
    /// DOCX：paragraphIndex 为 word/document.xml 中按文档顺序的 w:p 序号（0 基）。
    Docx {
        part: String,
        paragraph_index: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_start: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_end: Option<u32>,
    },
    /// PPTX：slideIndex 1 基。
    Pptx {
        slide_index: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shape_id: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        paragraph_index: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_start: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_end: Option<u32>,
    },
    /// XLSX：sheetName + A1 range；sheetIndex 0 基。
    Xlsx {
        sheet_name: String,
        sheet_index: u32,
        range: String,
    },
    /// EPUB：spine 0 基序号 + 章节内路径 + 字符偏移（Unicode 标量值）。
    Epub {
        spine_index: u32,
        href: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_start: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        char_end: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element_path: Option<String>,
    },
    /// CSV / TSV：行列均 1 基（含表头行）。
    Csv {
        row: u32,
        col: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        row_end: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        col_end: Option<u32>,
    },
}

fn default_basis() -> String {
    "source".into()
}

impl Anchor {
    pub fn kind_str(&self) -> &'static str {
        match self {
            Anchor::Pdf { .. } => "pdf",
            Anchor::Text { .. } => "text",
            Anchor::Docx { .. } => "docx",
            Anchor::Pptx { .. } => "pptx",
            Anchor::Xlsx { .. } => "xlsx",
            Anchor::Epub { .. } => "epub",
            Anchor::Csv { .. } => "csv",
        }
    }

    /// 对外 Annotation.page：PDF 为 1 基页码，PPTX 为 1 基幻灯片序号，其余为 None。
    pub fn page(&self) -> Option<u32> {
        match self {
            Anchor::Pdf { page, .. } => Some(*page),
            Anchor::Pptx { slide_index, .. } => Some(*slide_index),
            _ => None,
        }
    }

    /// 稳定排序键（同位置按字符顺序）。
    pub fn sort_key(&self) -> String {
        match self {
            Anchor::Pdf {
                page,
                rects,
                text_start,
                ..
            } => {
                let (x, y) = rects
                    .first()
                    .map(|r| (r[0], r[1]))
                    .unwrap_or((0.0, 0.0));
                format!(
                    "pdf:{page:06}:{:07}:{:07}:{:08}",
                    (y.clamp(0.0, 1.0) * 1_000_000.0).round() as u64,
                    (x.clamp(0.0, 1.0) * 1_000_000.0).round() as u64,
                    text_start.unwrap_or(0)
                )
            }
            Anchor::Text {
                line_start,
                col_start,
                char_start,
                ..
            } => format!(
                "text:{line_start:06}:{col_start:06}:{:010}",
                char_start.unwrap_or(0)
            ),
            Anchor::Docx {
                paragraph_index,
                char_start,
                ..
            } => format!(
                "docx:{paragraph_index:06}:{:06}",
                char_start.unwrap_or(0)
            ),
            Anchor::Pptx {
                slide_index,
                shape_id,
                paragraph_index,
                ..
            } => format!(
                "pptx:{slide_index:06}:{:06}:{:04}",
                shape_id.unwrap_or(0),
                paragraph_index.unwrap_or(0)
            ),
            Anchor::Xlsx {
                sheet_index,
                range,
                ..
            } => format!("xlsx:{sheet_index:04}:{range}"),
            Anchor::Epub {
                spine_index,
                href,
                char_start,
                ..
            } => format!(
                "epub:{spine_index:06}:{:010}:{href}",
                char_start.unwrap_or(0)
            ),
            Anchor::Csv {
                row,
                col,
                row_end,
                col_end,
            } => format!(
                "csv:{row:08}:{col:06}:{:08}:{:06}",
                row_end.unwrap_or(*row),
                col_end.unwrap_or(*col)
            ),
        }
    }

    /// 校验锚点是否合法；非法返回 INVALID_ARGUMENT。
    pub fn validate(&self) -> Result<(), AppError> {
        match self {
            Anchor::Pdf {
                page,
                rects,
                text_start,
                text_end,
                rotation,
            } => {
                if *page < 1 {
                    return Err(AppError::invalid_argument("PDF 锚点 page 必须从 1 开始"));
                }
                if rects.len() > 4096 {
                    return Err(AppError::invalid_argument("PDF 锚点 rects 数量过多"));
                }
                for r in rects {
                    if r.iter().any(|v| !v.is_finite() || *v < 0.0 || *v > 1.0) {
                        return Err(AppError::invalid_argument(
                            "PDF 锚点 rects 各值必须在 0..1 之间",
                        ));
                    }
                    if r[2] < 0.0 || r[3] < 0.0 {
                        return Err(AppError::invalid_argument("PDF 锚点 rects 的 w/h 不能为负"));
                    }
                }
                if let Some(rot) = rotation {
                    if !matches!(rot, 0 | 90 | 180 | 270) {
                        return Err(AppError::invalid_argument(
                            "PDF 锚点 rotation 只能是 0 / 90 / 180 / 270",
                        ));
                    }
                }
                if let (Some(s), Some(e)) = (text_start, text_end) {
                    if e < s {
                        return Err(AppError::invalid_argument(
                            "PDF 锚点 textEnd 不能小于 textStart",
                        ));
                    }
                }
                Ok(())
            }
            Anchor::Text {
                line_start,
                col_start,
                line_end,
                col_end,
                char_start,
                char_end,
                basis,
            } => {
                if *line_start < 1 || *col_start < 1 || *line_end < 1 || *col_end < 1 {
                    return Err(AppError::invalid_argument("文本锚点行列必须从 1 开始"));
                }
                if *line_end < *line_start
                    || (*line_end == *line_start && *col_end < *col_start)
                {
                    return Err(AppError::invalid_argument("文本锚点结束位置不能早于开始位置"));
                }
                if let (Some(s), Some(e)) = (char_start, char_end) {
                    if e < s {
                        return Err(AppError::invalid_argument(
                            "文本锚点 charEnd 不能小于 charStart",
                        ));
                    }
                }
                if basis != "source" {
                    return Err(AppError::invalid_argument("文本锚点 basis 只支持 source"));
                }
                Ok(())
            }
            Anchor::Docx {
                part,
                char_start,
                char_end,
                ..
            } => {
                if part.trim().is_empty() {
                    return Err(AppError::invalid_argument("DOCX 锚点 part 不能为空"));
                }
                if let (Some(s), Some(e)) = (char_start, char_end) {
                    if e < s {
                        return Err(AppError::invalid_argument(
                            "DOCX 锚点 charEnd 不能小于 charStart",
                        ));
                    }
                }
                Ok(())
            }
            Anchor::Pptx {
                slide_index,
                char_start,
                char_end,
                ..
            } => {
                if *slide_index < 1 {
                    return Err(AppError::invalid_argument("PPTX 锚点 slideIndex 必须从 1 开始"));
                }
                if let (Some(s), Some(e)) = (char_start, char_end) {
                    if e < s {
                        return Err(AppError::invalid_argument(
                            "PPTX 锚点 charEnd 不能小于 charStart",
                        ));
                    }
                }
                Ok(())
            }
            Anchor::Xlsx {
                sheet_name,
                range,
                ..
            } => {
                if sheet_name.trim().is_empty() {
                    return Err(AppError::invalid_argument("XLSX 锚点 sheetName 不能为空"));
                }
                if !is_valid_a1_range(range) {
                    return Err(AppError::invalid_argument(format!(
                        "XLSX 锚点 range 不是合法 A1 区域：{range}"
                    )));
                }
                Ok(())
            }
            Anchor::Epub {
                href,
                char_start,
                char_end,
                ..
            } => {
                if href.trim().is_empty() {
                    return Err(AppError::invalid_argument("EPUB 锚点 href 不能为空"));
                }
                if let (Some(s), Some(e)) = (char_start, char_end) {
                    if e < s {
                        return Err(AppError::invalid_argument(
                            "EPUB 锚点 charEnd 不能小于 charStart",
                        ));
                    }
                }
                Ok(())
            }
            Anchor::Csv {
                row,
                col,
                row_end,
                col_end,
            } => {
                if *row < 1 || *col < 1 {
                    return Err(AppError::invalid_argument("CSV 锚点行列必须从 1 开始"));
                }
                if let Some(re) = row_end {
                    if *re < *row {
                        return Err(AppError::invalid_argument("CSV 锚点 rowEnd 不能小于 row"));
                    }
                }
                if let Some(ce) = col_end {
                    if *ce < *col {
                        return Err(AppError::invalid_argument("CSV 锚点 colEnd 不能小于 col"));
                    }
                }
                Ok(())
            }
        }
    }
}

/// 解析 `anchor` JSON：`null` → None；对象 → 校验后的 Anchor；非法 → INVALID_ARGUMENT。
pub fn parse_anchor(value: &serde_json::Value) -> Result<Option<Anchor>, AppError> {
    if value.is_null() {
        return Ok(None);
    }
    let anchor: Anchor = serde_json::from_value(value.clone())
        .map_err(|e| AppError::invalid_argument(format!("锚点格式非法：{e}")))?;
    anchor.validate()?;
    Ok(Some(anchor))
}

/// 文档类型（schema kind）默认对应的锚点类型。
pub fn default_anchor_kind(doc_kind: &str) -> &'static str {
    match doc_kind {
        "pdf" => "pdf",
        "docx" => "docx",
        "pptx" => "pptx",
        "xlsx" => "xlsx",
        "epub" => "epub",
        "csv" => "csv",
        _ => "text",
    }
}

/// 锚点类型是否与文档类型匹配（unknown 文档不做限制）。
pub fn anchor_matches_doc(anchor_kind: &str, doc_kind: &str) -> bool {
    if doc_kind == "unknown" {
        return true;
    }
    default_anchor_kind(doc_kind) == anchor_kind
}

/// A1 或 A1:C5 区域校验。
pub fn is_valid_a1_range(range: &str) -> bool {
    let mut parts = range.split(':');
    let Some(a) = parts.next() else {
        return false;
    };
    let Some(b) = parts.next() else {
        return is_valid_a1_cell(a);
    };
    if parts.next().is_some() {
        return false;
    }
    let (Some((c1, r1)), Some((c2, r2))) = (parse_a1_cell(a), parse_a1_cell(b)) else {
        return false;
    };
    r1 <= r2 && c1 <= c2
}

pub fn is_valid_a1_cell(cell: &str) -> bool {
    parse_a1_cell(cell).is_some()
}

/// 解析 A1 单元格为 `(col 1 基, row 1 基)`。
pub fn parse_a1_cell(cell: &str) -> Option<(u32, u32)> {
    let bytes = cell.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    if i == 0 || i > 3 || i == bytes.len() {
        return None;
    }
    let col_str = &cell[..i];
    let row_str = &cell[i..];
    if row_str.starts_with('0') || !row_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut col: u32 = 0;
    for ch in col_str.bytes() {
        let up = ch.to_ascii_uppercase();
        if !up.is_ascii_uppercase() {
            return None;
        }
        col = col * 26 + (up - b'A' + 1) as u32;
    }
    let row: u32 = row_str.parse().ok()?;
    if col == 0 || col > 16_384 || row == 0 || row > 1_048_576 {
        return None;
    }
    Some((col, row))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchor_json_is_camel_case_with_kind() {
        let a = Anchor::Pdf {
            page: 12,
            rects: vec![[0.1, 0.2, 0.3, 0.04]],
            text_start: Some(1840),
            text_end: Some(1876),
            rotation: Some(0),
        };
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["kind"], "pdf");
        assert_eq!(v["page"], 12);
        assert_eq!(v["textStart"], 1840);
        assert_eq!(v["textEnd"], 1876);
        assert_eq!(v["rotation"], 0);
        assert_eq!(v["rects"][0][2], 0.3);

        let t = Anchor::Text {
            line_start: 42,
            col_start: 3,
            line_end: 43,
            col_end: 18,
            char_start: Some(1520),
            char_end: Some(1588),
            basis: "source".into(),
        };
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!(v["kind"], "text");
        assert_eq!(v["lineStart"], 42);
        assert_eq!(v["colEnd"], 18);
        assert_eq!(v["basis"], "source");
        assert!(t.validate().is_ok());

        let back: Anchor = serde_json::from_value(v).unwrap();
        assert_eq!(back, t);
    }

    #[test]
    fn all_five_anchor_kinds_roundtrip() {
        let samples = vec![
            Anchor::Pdf { page: 1, rects: vec![[0.0, 0.0, 0.5, 0.5]], text_start: None, text_end: None, rotation: None },
            Anchor::Text { line_start: 1, col_start: 1, line_end: 1, col_end: 2, char_start: None, char_end: None, basis: "source".into() },
            Anchor::Docx { part: "word/document.xml".into(), paragraph_index: 37, char_start: Some(5), char_end: Some(22) },
            Anchor::Pptx { slide_index: 4, shape_id: Some(12), paragraph_index: Some(2), char_start: Some(0), char_end: Some(10) },
            Anchor::Xlsx { sheet_name: "销售明细".into(), sheet_index: 0, range: "A1:C5".into() },
        ];
        for a in samples {
            a.validate().unwrap();
            let s = serde_json::to_string(&a).unwrap();
            let back: Anchor = serde_json::from_str(&s).unwrap();
            assert_eq!(a, back);
            assert_eq!(a.kind_str(), back.kind_str());
        }
    }

    #[test]
    fn invalid_anchors_are_rejected() {
        let bad = [
            serde_json::json!({"kind":"pdf","page":0,"rects":[]}),
            serde_json::json!({"kind":"pdf","page":1,"rects":[[0.1,0.2,1.5,0.1]]}),
            serde_json::json!({"kind":"pdf","page":1,"rects":[[0.1,-0.1,0.2,0.1]]}),
            serde_json::json!({"kind":"pdf","page":1,"rects":[],"rotation":45}),
            serde_json::json!({"kind":"text","lineStart":0,"colStart":1,"lineEnd":1,"colEnd":2,"basis":"source"}),
            serde_json::json!({"kind":"text","lineStart":2,"colStart":1,"lineEnd":1,"colEnd":2,"basis":"source"}),
            serde_json::json!({"kind":"text","lineStart":1,"colStart":1,"lineEnd":1,"colEnd":2,"basis":"rendered"}),
            serde_json::json!({"kind":"docx","part":"","paragraphIndex":0}),
            serde_json::json!({"kind":"pptx","slideIndex":0}),
            serde_json::json!({"kind":"xlsx","sheetName":"S","sheetIndex":0,"range":"1A"}),
            serde_json::json!({"kind":"xlsx","sheetName":"S","sheetIndex":0,"range":"A1:B2:C3"}),
            serde_json::json!({"kind":"xlsx","sheetName":"","sheetIndex":0,"range":"A1"}),
            serde_json::json!({"kind":"unknown","x":1}),
        ];
        for value in bad {
            let err = parse_anchor(&value).unwrap_err();
            assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument, "{value}");
        }
        assert_eq!(parse_anchor(&serde_json::Value::Null).unwrap(), None);
    }

    #[test]
    fn a1_ranges() {
        assert!(is_valid_a1_range("A1"));
        assert!(is_valid_a1_range("A1:C5"));
        assert!(is_valid_a1_range("XFD1048576"));
        assert!(!is_valid_a1_range("A0"));
        assert!(!is_valid_a1_range("XFE1"));
        assert!(!is_valid_a1_range("C5:A1"));
        assert!(!is_valid_a1_range(""));
        assert_eq!(parse_a1_cell("AA10"), Some((27, 10)));
    }
}