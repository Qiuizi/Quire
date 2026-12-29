//! 内存编辑会话：打开时读取快照字节、建立 umya 工作簿模型、记录打开时指纹与基线样本。
//!
//! 补丁只改内存模型；只有显式保存才写文件。会话数上限 4，超出时释放最早且无未保存修改的会话。

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use calamine::{Data, Reader};
use quire_core::AppError;

use crate::limits::OfficeLimits;
use crate::outline::SheetInfo;
use crate::xlsx_edit::scan::scan_warnings;
use crate::xlsx_edit::{fingerprint_hex, XlsxEditSession, MAX_SESSIONS};
use crate::zip_util::open_zip;

/// `(sheetIndex, row, col)` 0 基键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CellKey {
    pub sheet_index: u32,
    pub row: u32,
    pub col: u32,
}

/// 补丁应用后预期写回文件的值（写前 calamine 回读校验使用）。
#[derive(Debug, Clone, PartialEq)]
pub enum ExpectedCell {
    Clear,
    String(String),
    Number(f64),
    Bool(bool),
    /// 已归一化（无前导 `=`、空白折叠）。
    Formula(String),
}

/// calamine 读到的值的可比较快照。
#[derive(Debug, Clone, PartialEq)]
pub enum BaselineValue {
    Empty,
    String(String),
    Float(f64),
    Int(i64),
    Bool(bool),
    DateTime(String),
    DateTimeIso(String),
    DurationIso(String),
    Error(String),
}

/// 保存前抽样比对的未修改单元格基准。
#[derive(Debug, Clone)]
pub struct BaselineSample {
    pub sheet_index: u32,
    pub row: u32,
    pub col: u32,
    pub value: BaselineValue,
}

pub struct Session {
    pub id: String,
    pub doc_key: String,
    pub source_path: PathBuf,
    pub is_xlsm: bool,
    pub fingerprint: String,
    pub book: umya_spreadsheet::Workbook,
    pub sheets: Vec<SheetInfo>,
    pub warnings: Vec<String>,
    pub overwrite_recommended: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub dirty: bool,
    pub seq: u64,
    pub modified: BTreeMap<CellKey, ExpectedCell>,
    pub modified_order: Vec<CellKey>,
    pub baseline_samples: Vec<BaselineSample>,
    pub source_bytes: Vec<u8>,
    pub formula_count: u32,
    pub session_revision: u64,
    pub recalc_status: String,
    pub full_calc_on_load: bool,
    pub recalc_cells: BTreeMap<CellKey, crate::xlsx_edit::recalc::StoredRecalcCell>,
    pub recalc_issues: Vec<crate::xlsx_edit::recalc::XlsxFormulaIssue>,
    pub last_recalc: Option<crate::xlsx_edit::recalc::XlsxRecalcSummary>,
}

impl Session {
    pub fn dto(&self) -> XlsxEditSession {
        XlsxEditSession {
            session_id: self.id.clone(),
            fingerprint: self.fingerprint.clone(),
            sheets: self.sheets.clone(),
            warnings: self.warnings.clone(),
            overwrite_recommended: self.overwrite_recommended,
            editable: self.editable,
            read_only_reason: self.read_only_reason.clone(),
            formula_count: self.formula_count,
            recalc_status: self.recalc_status.clone(),
            full_calc_on_load: self.full_calc_on_load,
        }
    }

    pub fn record_modified(&mut self, key: CellKey, expected: ExpectedCell) {
        self.modified.insert(key, expected);
        if !self.modified_order.contains(&key) {
            self.modified_order.push(key);
        }
    }
}

#[derive(Default)]
pub struct StoreInner {
    pub sessions: HashMap<String, Session>,
    pub seq: u64,
}

#[derive(Default)]
pub struct XlsxEditStore {
    inner: Mutex<StoreInner>,
}

impl XlsxEditStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn lock(&self) -> std::sync::MutexGuard<'_, StoreInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 打开编辑会话：建立 umya 内存模型，扫描复杂元素并准备基线样本。
    pub fn open(
        &self,
        doc_key: &str,
        source_path: &Path,
        bytes: &[u8],
        limits: &OfficeLimits,
    ) -> Result<XlsxEditSession, AppError> {
        let ext = source_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "xlsx" && ext != "xlsm" {
            return Err(AppError::unsupported_format_reason(
                "仅支持编辑 .xlsx 与 .xlsm 文件",
                "extension",
            ));
        }
        let is_xlsm = ext == "xlsm";
        if is_encrypted_container(bytes) {
            return Err(AppError::unsupported_format_reason(
                "加密或受密码保护的工作簿不支持编辑",
                "encrypted",
            ));
        }

        // zip 预检（沿用 zip 炸弹上限）与必要部件检查。
        {
            let mut archive = open_zip(bytes, limits)?;
            for required in ["[Content_Types].xml", "xl/workbook.xml"] {
                if archive.by_name(required).is_err() {
                    return Err(AppError::parse_failed(format!(
                        "XLSX 缺少必要部件：{required}"
                    )));
                }
            }
        }

        let warnings = scan_warnings(bytes, is_xlsm, limits)?;
        let extract = crate::xlsx::extract_xlsx(bytes, limits)?;
        let sheets = extract.sheets;

        let book = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            umya_spreadsheet::reader::xlsx::read_reader(Cursor::new(bytes.to_vec()), true)
        }))
        .map_err(|_| AppError::parse_failed("XLSX 解析引擎内部异常，已安全中止"))?
        .map_err(|e| AppError::parse_failed(format!("XLSX 解析失败：{e}")))?;

        let book_names: Vec<String> = book
            .sheet_collection()
            .iter()
            .map(|s| s.name().to_string())
            .collect();
        if book_names.len() < sheets.len()
            || (book_names.len() != sheets.len() && sheets.len() < limits.max_sheets)
            || book_names
                .iter()
                .zip(sheets.iter())
                .any(|(a, b)| a != &b.name)
        {
            return Err(AppError::parse_failed(
                "XLSX 工作表列表与只读抽取结果不一致",
            ));
        }

        let baseline_samples = collect_baseline_samples(bytes, &sheets);
        let read_only_reason = match std::fs::metadata(source_path) {
            Ok(meta) if meta.permissions().readonly() => Some("attribute".to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                Some("permission".to_string())
            }
            _ => None,
        };

        let mut inner = self.lock();
        if inner.sessions.len() >= MAX_SESSIONS {
            let victim = inner
                .sessions
                .values()
                .filter(|s| !s.dirty)
                .min_by_key(|s| s.seq)
                .map(|s| s.id.clone());
            match victim {
                Some(id) => {
                    inner.sessions.remove(&id);
                }
                None => {
                    return Err(AppError::budget_exceeded(
                        inner.sessions.len() as u64,
                        MAX_SESSIONS as u64,
                    ));
                }
            }
        }
        let formula_count = crate::xlsx_edit::recalc::count_formulas(bytes);
        let full_calc_on_load = crate::xlsx_edit::recalc::full_calc_on_load(bytes);
        let recalc_status = if formula_count > 0 { "idle".to_string() } else { "notNeeded".to_string() };
        inner.seq += 1;
        let seq = inner.seq;
        let id = format!("xlsx-{}-{}", std::process::id(), seq);
        let session = Session {
            id: id.clone(),
            doc_key: doc_key.to_string(),
            source_path: source_path.to_path_buf(),
            is_xlsm,
            fingerprint: fingerprint_hex(bytes),
            book,
            sheets,
            overwrite_recommended: warnings.is_empty(),
            warnings,
            editable: true,
            read_only_reason,
            dirty: false,
            seq,
            modified: BTreeMap::new(),
            modified_order: Vec::new(),
            baseline_samples,
            source_bytes: bytes.to_vec(),
            formula_count,
            session_revision: 0,
            recalc_status,
            full_calc_on_load,
            recalc_cells: BTreeMap::new(),
            recalc_issues: Vec::new(),
            last_recalc: None,
        };
        let dto = session.dto();
        inner.sessions.insert(id, session);
        Ok(dto)
    }

    /// 释放会话（不存在时也返回成功，幂等）。
    pub fn close(&self, session_id: &str) {
        self.lock().sessions.remove(session_id);
    }

    /// 取会话的原文件路径与 doc_key（覆盖成功后登记 self-write 用）。
    pub fn session_source(&self, session_id: &str) -> Option<(PathBuf, String)> {
        self.lock()
            .sessions
            .get(session_id)
            .map(|s| (s.source_path.clone(), s.doc_key.clone()))
    }

    /// 取会话（不存在 → NOT_FOUND）。
    pub(crate) fn require<'a>(
        inner: &'a mut StoreInner,
        session_id: &str,
    ) -> Result<&'a mut Session, AppError> {
        inner
            .sessions
            .get_mut(session_id)
            .ok_or_else(|| AppError::not_found(format!("XLSX 编辑会话不存在：{session_id}")))
    }
}

/// OOXML 标准加密容器是 CFB（OLE 复合文档），魔数 D0 CF 11 E0 A1 B1 1A E1。
pub fn is_encrypted_container(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && bytes[..8] == [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]
}

fn collect_baseline_samples(bytes: &[u8], sheets: &[SheetInfo]) -> Vec<BaselineSample> {
    let Ok(mut wb) = calamine::open_workbook_auto_from_rs(Cursor::new(bytes.to_vec())) else {
        return Vec::new();
    };
    let mut samples = Vec::new();
    for (idx, sheet) in sheets.iter().enumerate() {
        let Ok(range) = wb.worksheet_range(&sheet.name) else {
            continue;
        };
        let (base_row, base_col) = range.start().unwrap_or((0, 0));
        let mut first: Vec<BaselineSample> = Vec::new();
        let mut last: VecDeque<BaselineSample> = VecDeque::new();
        'rows: for (ri, row) in range.rows().enumerate() {
            for (ci, cell) in row.iter().enumerate() {
                if matches!(cell, Data::Empty) {
                    continue;
                }
                let sample = BaselineSample {
                    sheet_index: idx as u32,
                    row: base_row + ri as u32,
                    col: base_col + ci as u32,
                    value: baseline_value(cell),
                };
                if first.len() < 8 {
                    first.push(sample);
                } else {
                    if last.len() == 8 {
                        last.pop_front();
                    }
                    last.push_back(sample);
                }
                if first.len() == 8 && last.len() == 8 && ri > 10_000 {
                    // 超大表只保留已扫描到的首尾样本，避免长时间占用打开阶段。
                    break 'rows;
                }
            }
        }
        samples.extend(first);
        for s in last {
            if !samples
                .iter()
                .any(|x| x.sheet_index == s.sheet_index && x.row == s.row && x.col == s.col)
            {
                samples.push(s);
            }
        }
    }
    samples
}

/// 把 calamine `Data` 归一化成可比较快照。
pub fn baseline_value(data: &Data) -> BaselineValue {
    match data {
        Data::Empty => BaselineValue::Empty,
        Data::String(s) => BaselineValue::String(s.clone()),
        Data::Float(f) => BaselineValue::Float(normalize_float(*f)),
        Data::Int(i) => BaselineValue::Int(*i),
        Data::Bool(b) => BaselineValue::Bool(*b),
        Data::DateTime(dt) => BaselineValue::DateTime(format!("{dt:?}")),
        Data::DateTimeIso(s) => BaselineValue::DateTimeIso(s.clone()),
        Data::DurationIso(s) => BaselineValue::DurationIso(s.clone()),
        Data::Error(e) => BaselineValue::Error(format!("{e:?}")),
    }
}

pub fn normalize_float(f: f64) -> f64 {
    if f == 0.0 {
        0.0
    } else {
        f
    }
}