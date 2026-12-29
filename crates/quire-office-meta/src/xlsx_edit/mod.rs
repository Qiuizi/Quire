//! M2-T6：XLSX 轻量单元格编辑（读取窗口 / 单元格、批量补丁、安全另存为与覆盖）。
//!
//! - 读取与写后校验：`calamine`；写回：`umya-spreadsheet 3.1.1`（MIT）。
//! - 补丁只改内存会话模型，只有 `xlsx_save_as` / `xlsx_overwrite` 才写文件。
//! - 写前统一走「同目录临时文件 + sync_all + zip 完整性 + calamine 回读校验」安全门。
//! - 不实现样式修改、增删行列、工作表增删改名。

pub mod patch;
pub(crate) mod function_names;
pub mod recalc;
pub mod read;
pub mod save;
pub mod scan;
pub mod session;
pub mod validate;

use serde::{Deserialize, Serialize};

pub use patch::apply_patches;
pub use read::{build_cell, build_window, cell_get, parse_address};
pub use recalc::{XlsxFormulaIssue, XlsxFunctionInfo, XlsxRecalcCell, XlsxRecalcErrors, XlsxRecalcResult, XlsxRecalcSummary};
pub use scan::scan_warnings;
pub use save::{overwrite, save_as};
pub use session::{Session, XlsxEditStore};
pub use validate::validate_written;

use crate::outline::SheetInfo;

/// 同时保留的内存编辑会话上限。
pub const MAX_SESSIONS: usize = 4;
/// 单次窗口读取的最大单元格数（rowCount × colCount）。
pub const MAX_WINDOW_CELLS: u64 = 20_000;
/// Excel 工作表最大行数 / 列数（1 基）。
pub const MAX_ROWS: u32 = 1_048_576;
pub const MAX_COLS: u32 = 16_384;

/// `xlsx_edit_open` 响应（camelCase，与前端契约 1:1）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEditSession {
    pub session_id: String,
    pub fingerprint: String,
    pub sheets: Vec<SheetInfo>,
    pub warnings: Vec<String>,
    pub overwrite_recommended: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub formula_count: u32,
    pub recalc_status: String,
    pub full_calc_on_load: bool,
}

/// 单元格只读样式元数据。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellStyle {
    pub bold: bool,
    pub italic: bool,
    pub number_format: Option<String>,
    pub fill_color: Option<String>,
    pub font_color: Option<String>,
    pub horizontal_align: Option<String>,
}

/// 单元格读取结构（`valueType` / `value` / `display` / `formula` / `style`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCell {
    pub address: String,
    pub value_type: String,
    pub value: serde_json::Value,
    pub display: String,
    pub formula: Option<String>,
    pub style: Option<XlsxCellStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recalc_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsupported: Option<bool>,
}

/// 窗口读取响应（rowStart / colStart 0 基）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxWindow {
    pub sheet_index: u32,
    pub row_start: u32,
    pub col_start: u32,
    pub cells: Vec<Vec<XlsxCell>>,
}

/// 批量单元格补丁。`kind` 为 string / number / bool / formula / clear。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum XlsxPatch {
    String {
        sheet_index: u32,
        address: String,
        value: String,
    },
    Number {
        sheet_index: u32,
        address: String,
        value: f64,
    },
    Bool {
        sheet_index: u32,
        address: String,
        value: bool,
    },
    Formula {
        sheet_index: u32,
        address: String,
        value: String,
    },
    Clear {
        sheet_index: u32,
        address: String,
    },
}

impl XlsxPatch {
    pub fn sheet_index(&self) -> u32 {
        match self {
            Self::String { sheet_index, .. }
            | Self::Number { sheet_index, .. }
            | Self::Bool { sheet_index, .. }
            | Self::Formula { sheet_index, .. }
            | Self::Clear { sheet_index, .. } => *sheet_index,
        }
    }

    pub fn address(&self) -> &str {
        match self {
            Self::String { address, .. }
            | Self::Number { address, .. }
            | Self::Bool { address, .. }
            | Self::Formula { address, .. }
            | Self::Clear { address, .. } => address,
        }
    }
}

/// `xlsx_apply_patches` 响应。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxPatchResult {
    pub applied: u32,
    pub changed: Vec<XlsxCell>,
    pub recalc: Option<XlsxRecalcResult>,
}

/// `xlsx_save_as` / `xlsx_overwrite` 响应。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSaveResult {
    pub target_path: String,
    pub fingerprint: String,
    pub backup_path: Option<String>,
    pub validated: bool,
    pub warnings: Vec<String>,
}

/// 归一化公式文本：去首尾空白、去前导 `=`、空白折叠为单空格。
pub fn normalize_formula(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_eq = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
    without_eq
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// 同目录路径比较：优先 canonicalize，失败时按小写字符串比较（Windows 大小写不敏感）。
pub fn same_path(a: &std::path::Path, b: &std::path::Path) -> bool {
    let canon = |p: &std::path::Path| {
        std::fs::canonicalize(p)
            .unwrap_or_else(|_| p.to_path_buf())
            .to_string_lossy()
            .to_ascii_lowercase()
    };
    canon(a) == canon(b)
}

/// blake3 十六进制小写指纹（与 quire-store 的 fingerprint_hex 同规则）。
pub fn fingerprint_hex(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}