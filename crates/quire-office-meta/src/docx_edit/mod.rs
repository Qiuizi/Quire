//! M3-T3：DOCX 局部节点改写（Surgical Patch），仅属性级样式（D2）。
//! 只重写 `word/document.xml` 中被修改的 `w:p` 字节区间，其余 zip 条目原始压缩字节透传。

pub mod numbering;
pub mod package;
pub mod parse;
pub mod patch;
pub mod sections;
pub mod session;

use serde::{Deserialize, Deserializer, Serialize};

pub use parse::{parse_blocks, parse_styles, StyleSet};
pub use patch::apply_patch_to_xml;
pub use sections::DocxSectionSetup;
pub use session::{DocxEditStore, DocxDraft, DocxSaveResult, DocxSessionInfo};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRun {
    pub char_start: u32,
    pub char_end: u32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub font_family: Option<String>,
    pub font_size_pt: Option<f64>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphFormat {
    pub align: Option<String>,
    pub line_spacing: Option<f64>,
    pub space_before_pt: Option<f64>,
    pub space_after_pt: Option<f64>,
    pub first_line_indent_pt: Option<f64>,
    pub left_indent_pt: Option<f64>,
    pub right_indent_pt: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTablePosition {
    pub table_index: u32,
    pub row: u32,
    pub col: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxListInfo {
    pub num_id: String,
    pub level: u8,
    pub list_kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxHyperlink {
    pub char_start: u32,
    pub char_end: u32,
    pub target: DocxHyperlinkTarget,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBookmark {
    pub name: String,
    pub paragraph_index: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBlock {
    pub paragraph_index: u32,
    pub kind: String,
    pub heading_level: Option<u8>,
    pub style_id: Option<String>,
    pub text: String,
    pub text_hash: String,
    pub table: Option<DocxTablePosition>,
    pub editable: bool,
    pub read_only_reasons: Vec<String>,
    pub runs: Vec<DocxRun>,
    pub paragraph_format: Option<DocxParagraphFormat>,
    #[serde(default)]
    pub list: Option<DocxListInfo>,
    #[serde(default)]
    pub hyperlinks: Vec<DocxHyperlink>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxReadOnlyNode {
    pub paragraph_index: u32,
    pub reasons: Vec<String>,
    pub nested: bool,
}

fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DocxPatch {
    ReplaceText {
        paragraph_index: u32,
        base_text_hash: String,
        text: String,
    },
    SetRunStyle {
        paragraph_index: u32,
        base_text_hash: String,
        char_start: u32,
        char_end: u32,
        #[serde(default)]
        bold: Option<bool>,
        #[serde(default)]
        italic: Option<bool>,
        #[serde(default)]
        underline: Option<bool>,
    },
    SetRunFormat {
        paragraph_index: u32,
        base_text_hash: String,
        char_start: u32,
        char_end: u32,
        #[serde(default)]
        bold: Option<bool>,
        #[serde(default)]
        italic: Option<bool>,
        #[serde(default)]
        underline: Option<bool>,
        #[serde(default)]
        strike: Option<bool>,
        #[serde(default, deserialize_with = "double_option")]
        font_family: Option<Option<String>>,
        #[serde(default, deserialize_with = "double_option")]
        font_size_pt: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        color: Option<Option<String>>,
    },
    SetParagraphStyle {
        paragraph_index: u32,
        base_text_hash: String,
        style_id: String,
    },
    SetParagraphFormat {
        paragraph_index: u32,
        base_text_hash: String,
        #[serde(default)]
        align: Option<String>,
        #[serde(default, deserialize_with = "double_option")]
        line_spacing: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        space_before_pt: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        space_after_pt: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        first_line_indent_pt: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        left_indent_pt: Option<Option<f64>>,
        #[serde(default, deserialize_with = "double_option")]
        right_indent_pt: Option<Option<f64>>,
    },
    SetList {
        paragraph_indexes: Vec<u32>,
        base_text_hashes: Vec<String>,
        list_kind: String,
        #[serde(default)]
        numbering_mode: Option<String>,
    },
    ChangeListLevel {
        paragraph_indexes: Vec<u32>,
        base_text_hashes: Vec<String>,
        delta: i32,
    },
    SetHyperlink {
        paragraph_index: u32,
        base_text_hash: String,
        char_start: u32,
        char_end: u32,
        target: DocxHyperlinkTarget,
        #[serde(default)]
        text: Option<String>,
    },
    RemoveHyperlink {
        paragraph_index: u32,
        base_text_hash: String,
        char_start: u32,
        char_end: u32,
    },
    SetSectionPageMargins {
        apply_to: String,
        #[serde(default)]
        section_index: Option<u32>,
        margin_top_cm: f64,
        margin_bottom_cm: f64,
        margin_left_cm: f64,
        margin_right_cm: f64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DocxHyperlinkTarget {
    External { url: String },
    Anchor { bookmark: String },
}

impl DocxHyperlinkTarget {
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            DocxHyperlinkTarget::External { url } => {
                serde_json::json!({ "kind": "external", "url": url })
            }
            DocxHyperlinkTarget::Anchor { bookmark } => {
                serde_json::json!({ "kind": "anchor", "bookmark": bookmark })
            }
        }
    }
}

impl DocxPatch {
    pub fn paragraph_index(&self) -> u32 {
        match self {
            DocxPatch::ReplaceText { paragraph_index, .. }
            | DocxPatch::SetRunStyle { paragraph_index, .. }
            | DocxPatch::SetRunFormat { paragraph_index, .. }
            | DocxPatch::SetParagraphStyle { paragraph_index, .. }
            | DocxPatch::SetParagraphFormat { paragraph_index, .. } => *paragraph_index,
            DocxPatch::SetList { paragraph_indexes, .. }
            | DocxPatch::ChangeListLevel { paragraph_indexes, .. } => {
                paragraph_indexes.first().copied().unwrap_or(0)
            }
            DocxPatch::SetHyperlink { paragraph_index, .. }
            | DocxPatch::RemoveHyperlink { paragraph_index, .. } => *paragraph_index,
            DocxPatch::SetSectionPageMargins { section_index, .. } => {
                section_index.unwrap_or(0)
            }
        }
    }

    pub fn paragraph_indexes(&self) -> Vec<u32> {
        match self {
            DocxPatch::SetList { paragraph_indexes, .. }
            | DocxPatch::ChangeListLevel { paragraph_indexes, .. } => paragraph_indexes.clone(),
            _ => vec![self.paragraph_index()],
        }
    }

    pub fn is_multi(&self) -> bool {
        matches!(
            self,
            DocxPatch::SetList { .. } | DocxPatch::ChangeListLevel { .. }
        )
    }

    pub fn base_text_hash(&self) -> &str {
        match self {
            DocxPatch::ReplaceText { base_text_hash, .. }
            | DocxPatch::SetRunStyle { base_text_hash, .. }
            | DocxPatch::SetRunFormat { base_text_hash, .. }
            | DocxPatch::SetParagraphStyle { base_text_hash, .. }
            | DocxPatch::SetParagraphFormat { base_text_hash, .. } => base_text_hash,
            DocxPatch::SetList { base_text_hashes, .. }
            | DocxPatch::ChangeListLevel { base_text_hashes, .. } => {
                base_text_hashes.first().map(|s| s.as_str()).unwrap_or("")
            }
            DocxPatch::SetHyperlink { base_text_hash, .. }
            | DocxPatch::RemoveHyperlink { base_text_hash, .. } => base_text_hash,
            DocxPatch::SetSectionPageMargins { .. } => "",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPatchResult {
    pub applied: u32,
    pub changed: Vec<DocxBlock>,
    pub warnings: Vec<String>,
}

pub fn text_hash(text: &str) -> String {
    blake3::hash(text.as_bytes()).to_hex().to_string()
}