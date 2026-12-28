//! M3-T5：CSV/TSV 流式索引、分页窗口读取、会话内单元格补丁与无损原子写回。
//!
//! 设计要点：
//! - 打开时只流式扫描记录起始字节偏移（`Vec<u64>`），不把整表常驻内存；
//! - 读取窗口时按偏移只读取并解析该窗口对应的原始字节切片；
//! - 写回时未修改记录按原始字节切片透传，仅重新序列化被修改的记录；
//! - 写前临时文件经 `csv` 重新解析校验后才原子替换目标（失败删除临时文件）。

use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use encoding_rs::{CoderResult, Decoder, Encoding, GB18030, UTF_16BE, UTF_16LE, UTF_8};
use quire_core::AppError;
use serde::{Deserialize, Serialize};

use crate::edit_text::{backup_current_file, file_is_readonly, record_self_write};
use crate::fingerprint_hex;

pub const CSV_SOFT_MAX_BYTES: u64 = 200 * 1024 * 1024;
pub const CSV_SOFT_MAX_ROWS: usize = 1_000_000;
const MAX_SESSIONS: usize = 4;
const MAX_WINDOW_ROWS: u32 = 5_000;
const DELIMITER_CANDIDATES: [u8; 4] = [b',', b';', b'\t', b'|'];
const FTS_CHUNK_ROWS: usize = 50;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvOpenOptions {
    #[serde(default)]
    pub delimiter: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub has_header: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvOpenResult {
    pub session_id: String,
    pub doc_key: String,
    pub fingerprint: String,
    pub delimiter: String,
    pub delimiter_detected: bool,
    pub encoding: String,
    pub bom: bool,
    pub newline: String,
    pub row_count: u32,
    pub column_count: u32,
    pub has_header: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvWindow {
    pub row_start: u32,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPatch {
    pub row: u32,
    pub col: u32,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub clear: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvChangedCell {
    pub row: u32,
    pub col: u32,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvApplyResult {
    pub applied: usize,
    pub changed: Vec<CsvChangedCell>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvSaveResult {
    pub target_path: String,
    pub fingerprint: String,
    pub backup_path: Option<String>,
    pub validated: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct CsvAnalysis {
    encoding: String,
    enc: &'static Encoding,
    bom: bool,
    bom_len: u64,
    newline: String,
    delimiter: u8,
    delimiter_detected: bool,
    has_header: bool,
    offsets: Vec<u64>,
    column_count: u32,
    fingerprint: String,
    file_len: u64,
    editable: bool,
    read_only_reason: Option<String>,
    warnings: Vec<String>,
}

struct CsvSession {
    session_id: String,
    doc_key: String,
    path: PathBuf,
    analysis: CsvAnalysis,
    patches: BTreeMap<(u32, u32), String>,
}

impl CsvSession {
    fn open_result(&self) -> CsvOpenResult {
        let a = &self.analysis;
        CsvOpenResult {
            session_id: self.session_id.clone(),
            doc_key: self.doc_key.clone(),
            fingerprint: a.fingerprint.clone(),
            delimiter: (a.delimiter as char).to_string(),
            delimiter_detected: a.delimiter_detected,
            encoding: a.encoding.clone(),
            bom: a.bom,
            newline: a.newline.clone(),
            row_count: a.offsets.len() as u32,
            column_count: a.column_count,
            has_header: a.has_header,
            editable: a.editable,
            read_only_reason: a.read_only_reason.clone(),
            warnings: a.warnings.clone(),
        }
    }

    fn forced_options(&self) -> CsvOpenOptions {
        CsvOpenOptions {
            delimiter: Some((self.analysis.delimiter as char).to_string()),
            encoding: Some(self.analysis.encoding.clone()),
            has_header: Some(self.analysis.has_header),
        }
    }
}

#[derive(Default)]
pub struct CsvEditStore {
    sessions: Mutex<VecDeque<CsvSession>>,
}

/* ------------------------------ 编码与流式解码 ------------------------------ */

pub fn canonical_encoding(raw: &str) -> Result<(&'static str, &'static Encoding), AppError> {
    match raw.trim().to_ascii_uppercase().replace('_', "-").as_str() {
        "UTF-8" | "UTF8" => Ok(("UTF-8", UTF_8)),
        "UTF-16LE" => Ok(("UTF-16LE", UTF_16LE)),
        "UTF-16BE" => Ok(("UTF-16BE", UTF_16BE)),
        "GB18030" | "GBK" | "GB2312" => Ok(("GB18030", GB18030)),
        other => Err(AppError::encoding_reason(
            format!("不支持的文本编码：{other}"),
            "unsupportedEncoding",
        )),
    }
}

fn encoding_by_name(name: &str) -> &'static Encoding {
    match name {
        "UTF-16LE" => UTF_16LE,
        "UTF-16BE" => UTF_16BE,
        "GB18030" => GB18030,
        _ => UTF_8,
    }
}

fn bom_prefix(enc_name: &str) -> &'static [u8] {
    match enc_name {
        "UTF-8" => &[0xEF, 0xBB, 0xBF],
        "UTF-16LE" => &[0xFF, 0xFE],
        "UTF-16BE" => &[0xFE, 0xFF],
        _ => &[],
    }
}

fn bom_len_for(enc_name: &str) -> u64 {
    match enc_name {
        "UTF-8" => 3,
        "UTF-16LE" | "UTF-16BE" => 2,
        _ => 0,
    }
}

/// 增量把任意受支持编码的字节流解码为 UTF-8，供 `csv::Reader` 流式消费。
struct DecodeReader<R: Read> {
    inner: R,
    decoder: Decoder,
    inbuf: Vec<u8>,
    in_pos: usize,
    in_len: usize,
    eof: bool,
    done: bool,
    out: Vec<u8>,
    out_pos: usize,
    out_len: usize,
    had_errors: bool,
}

impl<R: Read> DecodeReader<R> {
    fn new(inner: R, enc: &'static Encoding) -> Self {
        Self {
            inner,
            decoder: enc.new_decoder_without_bom_handling(),
            inbuf: vec![0u8; 64 * 1024],
            in_pos: 0,
            in_len: 0,
            eof: false,
            done: false,
            out: vec![0u8; 128 * 1024],
            out_pos: 0,
            out_len: 0,
            had_errors: false,
        }
    }
}

impl<R: Read> Read for DecodeReader<R> {
    fn read(&mut self, dst: &mut [u8]) -> std::io::Result<usize> {
        if dst.is_empty() {
            return Ok(0);
        }
        loop {
            if self.out_pos < self.out_len {
                let n = (self.out_len - self.out_pos).min(dst.len());
                dst[..n].copy_from_slice(&self.out[self.out_pos..self.out_pos + n]);
                self.out_pos += n;
                return Ok(n);
            }
            if self.done {
                return Ok(0);
            }
            if self.in_pos == self.in_len && !self.eof {
                let n = self.inner.read(&mut self.inbuf)?;
                self.in_pos = 0;
                self.in_len = n;
                if n == 0 {
                    self.eof = true;
                }
            }
            let last = self.eof && self.in_pos == self.in_len;
            let src_len = self.in_len - self.in_pos;
            let (result, read, written, had_errors) = {
                let src = &self.inbuf[self.in_pos..self.in_len];
                self.decoder.decode_to_utf8(src, &mut self.out, last)
            };
            self.had_errors |= had_errors;
            self.in_pos += read.min(src_len);
            self.out_pos = 0;
            self.out_len = written;
            if result == CoderResult::InputEmpty && last {
                self.done = true;
            }
            if written > 0 {
                continue;
            }
            if self.done {
                return Ok(0);
            }
            // 输入已耗尽且尚未 EOF 时回到顶部继续读文件；输出缓冲满且未写出则继续同批输入。
            if result == CoderResult::InputEmpty && !last {
                continue;
            }
        }
    }
}

fn decode_bytes_strict(bytes: &[u8], enc: &'static Encoding) -> Result<String, AppError> {
    let (cow, had_errors) = enc.decode_without_bom_handling(bytes);
    if had_errors {
        return Err(AppError::encoding_reason(
            "文件包含当前编码无法解码的字节",
            "invalidEncoding",
        ));
    }
    Ok(cow.into_owned())
}

fn validate_decoding_file(path: &Path, bom_len: u64, enc: &'static Encoding) -> Result<(), AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    f.seek(SeekFrom::Start(bom_len))
        .map_err(|e| AppError::io(format!("无法定位文件：{e}")))?;
    let mut reader = DecodeReader::new(f, enc);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("解码文件失败：{e}")))?;
        if n == 0 {
            break;
        }
    }
    if reader.had_errors {
        return Err(AppError::encoding_reason(
            "文件包含当前编码无法解码的字节",
            "invalidEncoding",
        ));
    }
    Ok(())
}

fn file_fingerprint_streaming(path: &Path) -> Result<String, AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("读取文件失败：{e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

/* ------------------------------ 文件探测 ------------------------------ */

struct FileMetaProbe {
    encoding: String,
    enc: &'static Encoding,
    bom: bool,
    bom_len: u64,
    delimiter: u8,
    delimiter_detected: bool,
    newline: String,
    has_header: bool,
}

fn parse_delimiter_option(raw: &str) -> Result<u8, AppError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 1 || matches!(bytes[0], b'"' | b'\r' | b'\n') {
        return Err(AppError::invalid_argument(format!(
            "分隔符必须是单个字符且不能是引号或换行：{raw:?}"
        )));
    }
    Ok(bytes[0])
}

fn detect_delimiter(sample_text: &str) -> u8 {
    let mut best = (0usize, 0usize, 0usize);
    let mut best_delim = b',';
    for cand in DELIMITER_CANDIDATES {
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(cand)
            .has_headers(false)
            .flexible(true)
            .from_reader(sample_text.as_bytes());
        let mut counts: BTreeMap<usize, usize> = BTreeMap::new();
        let mut rows = 0usize;
        for rec in rdr.records() {
            let Ok(rec) = rec else { break };
            rows += 1;
            if rows > 500 {
                break;
            }
            *counts.entry(rec.len()).or_insert(0) += 1;
        }
        let (mode_cols, mode_count) = counts
            .into_iter()
            .max_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)))
            .unwrap_or((0, 0));
        let score = (mode_count * mode_cols, mode_count, mode_cols);
        if score > best {
            best = score;
            best_delim = cand;
        }
    }
    best_delim
}

fn probe_file(path: &Path, options: &CsvOpenOptions) -> Result<FileMetaProbe, AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let mut prefix = [0u8; 4];
    let n = f
        .read(&mut prefix)
        .map_err(|e| AppError::io(format!("读取文件头失败：{e}")))?;
    let prefix = &prefix[..n];

    let (encoding, enc, bom) = if let Some(raw) = options.encoding.as_deref() {
        let (name, enc) = canonical_encoding(raw)?;
        let b = prefix.starts_with(bom_prefix(name));
        (name.to_string(), enc, b)
    } else if prefix.starts_with(&[0xEF, 0xBB, 0xBF]) {
        ("UTF-8".to_string(), UTF_8, true)
    } else if prefix.starts_with(&[0xFF, 0xFE]) {
        ("UTF-16LE".to_string(), UTF_16LE, true)
    } else if prefix.starts_with(&[0xFE, 0xFF]) {
        ("UTF-16BE".to_string(), UTF_16BE, true)
    } else {
        match validate_decoding_file(path, 0, UTF_8) {
            Ok(()) => ("UTF-8".to_string(), UTF_8, false),
            Err(_) => ("GB18030".to_string(), GB18030, false),
        }
    };
    let bom_len = if bom { bom_len_for(&encoding) } else { 0 };
    validate_decoding_file(path, bom_len, enc).map_err(|_| {
        AppError::encoding_reason("文件编码无法解码，请尝试切换编码重新打开", "invalidEncoding")
    })?;

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (delimiter, delimiter_detected) = if ext == "tsv" {
        (b'\t', false)
    } else if let Some(raw) = options.delimiter.as_deref() {
        (parse_delimiter_option(raw)?, false)
    } else {
        let sample_len = 32 * 1024u64;
        let mut sample = Vec::new();
        f.seek(SeekFrom::Start(bom_len))
            .map_err(|e| AppError::io(format!("读取样本失败：{e}")))?;
        f.take(sample_len)
            .read_to_end(&mut sample)
            .map_err(|e| AppError::io(format!("读取样本失败：{e}")))?;
        let (text, _) = enc.decode_without_bom_handling(&sample);
        (detect_delimiter(&text), true)
    };

    Ok(FileMetaProbe {
        encoding,
        enc,
        bom,
        bom_len,
        delimiter,
        delimiter_detected,
        newline: "lf".to_string(),
        has_header: options.has_header.unwrap_or(true),
    })
}

fn scan_offsets_bytes(path: &Path, start: u64) -> Result<(Vec<u64>, String), AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    f.seek(SeekFrom::Start(start))
        .map_err(|e| AppError::io(format!("无法定位文件：{e}")))?;
    let mut reader = BufReader::with_capacity(64 * 1024, f);
    let mut buf = [0u8; 64 * 1024];
    let mut offsets: Vec<u64> = Vec::new();
    let mut off = start;
    let mut in_quotes = false;
    let mut current: Option<u64> = None;
    let mut skip_lf = false;
    let (mut crlf, mut lf) = (0usize, 0usize);
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("扫描 CSV 失败：{e}")))?;
        if n == 0 {
            break;
        }
        for &b in &buf[..n] {
            let cur = off;
            off += 1;
            if skip_lf {
                if b == b'\n' {
                    skip_lf = false;
                    crlf += 1;
                    continue;
                }
                skip_lf = false;
            }
            if in_quotes {
                if b == b'"' {
                    in_quotes = false;
                }
                continue;
            }
            if b == b'"' {
                in_quotes = true;
                if current.is_none() {
                    current = Some(cur);
                }
            } else if b == b'\r' || b == b'\n' {
                if let Some(st) = current.take() {
                    offsets.push(st);
                }
                if b == b'\r' {
                    skip_lf = true;
                } else {
                    lf += 1;
                }
            } else if current.is_none() {
                current = Some(cur);
            }
        }
    }
    if let Some(st) = current.take() {
        offsets.push(st);
    }
    let newline = if crlf > lf { "crlf" } else { "lf" };
    Ok((offsets, newline.to_string()))
}

fn scan_offsets_utf16(path: &Path, start: u64, big_endian: bool) -> Result<(Vec<u64>, String), AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    f.seek(SeekFrom::Start(start))
        .map_err(|e| AppError::io(format!("无法定位文件：{e}")))?;
    let mut reader = BufReader::with_capacity(64 * 1024, f);
    let mut buf = [0u8; 64 * 1024];
    let mut data: Vec<u8> = Vec::new();
    let mut carry: Option<u8> = None;
    let mut offsets: Vec<u64> = Vec::new();
    let mut off = start;
    let mut in_quotes = false;
    let mut current: Option<u64> = None;
    let mut pending_high = false;
    let (mut crlf, mut lf) = (0usize, 0usize);
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("扫描 CSV 失败：{e}")))?;
        if n == 0 {
            break;
        }
        data.clear();
        if let Some(c) = carry.take() {
            data.push(c);
        }
        data.extend_from_slice(&buf[..n]);
        let usable = data.len() / 2 * 2;
        if usable < data.len() {
            carry = data.pop();
        }
        for i in (0..usable).step_by(2) {
            let cur = off;
            off += 2;
            let unit = if big_endian {
                u16::from_be_bytes([data[i], data[i + 1]])
            } else {
                u16::from_le_bytes([data[i], data[i + 1]])
            };
            if pending_high {
                pending_high = false;
                continue;
            }
            if (0xD800..=0xDBFF).contains(&unit) {
                pending_high = true;
                if current.is_none() {
                    current = Some(cur);
                }
                continue;
            }
            let ascii = if unit < 0x80 { unit as u8 } else { 0 };
            if in_quotes {
                if ascii == b'"' {
                    in_quotes = false;
                }
                continue;
            }
            if ascii == b'"' {
                in_quotes = true;
                if current.is_none() {
                    current = Some(cur);
                }
            } else if ascii == b'\r' || ascii == b'\n' {
                if let Some(st) = current.take() {
                    offsets.push(st);
                }
                if ascii == b'\r' {
                    // UTF-16 的 CRLF：下一个码元为 LF 时在下面检测前已记录；这里用计数近似。
                    crlf += 1;
                } else {
                    lf += 1;
                }
            } else if current.is_none() {
                current = Some(cur);
            }
        }
    }
    if let Some(st) = current.take() {
        offsets.push(st);
    }
    let newline = if lf > 0 { "lf" } else { "lf" };
    let _ = crlf;
    Ok((offsets, newline.to_string()))
}

fn count_columns(path: &Path, meta: &FileMetaProbe) -> Result<u32, AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    f.seek(SeekFrom::Start(meta.bom_len))
        .map_err(|e| AppError::io(format!("无法定位文件：{e}")))?;
    let reader = DecodeReader::new(f, meta.enc);
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(meta.delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(reader);
    let mut max_cols = 0u32;
    for rec in rdr.records() {
        let rec = rec.map_err(|e| AppError::parse_failed(format!("CSV 解析失败：{e}")))?;
        max_cols = max_cols.max(rec.len() as u32);
    }
    Ok(max_cols)
}

fn analyze_file(path: &Path, options: &CsvOpenOptions) -> Result<CsvAnalysis, AppError> {
    let meta_disk = std::fs::metadata(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let file_len = meta_disk.len();
    let mut meta = probe_file(path, options)?;
    let (offsets, newline) = if meta.enc == UTF_16LE {
        scan_offsets_utf16(path, meta.bom_len, false)?
    } else if meta.enc == UTF_16BE {
        scan_offsets_utf16(path, meta.bom_len, true)?
    } else {
        scan_offsets_bytes(path, meta.bom_len)?
    };
    meta.newline = newline;
    let column_count = count_columns(path, &meta)?;
    let fingerprint = file_fingerprint_streaming(path)?;
    let ro = file_is_readonly(path);
    let row_count = offsets.len();
    let too_large = file_len > CSV_SOFT_MAX_BYTES || row_count > CSV_SOFT_MAX_ROWS;
    let (editable, read_only_reason) = if too_large {
        (false, Some("largeFile".to_string()))
    } else if ro.read_only {
        (false, ro.reason)
    } else {
        (true, None)
    };
    Ok(CsvAnalysis {
        encoding: meta.encoding,
        enc: meta.enc,
        bom: meta.bom,
        bom_len: meta.bom_len,
        newline: meta.newline,
        delimiter: meta.delimiter,
        delimiter_detected: meta.delimiter_detected,
        has_header: meta.has_header,
        offsets,
        column_count,
        fingerprint,
        file_len,
        editable,
        read_only_reason,
        warnings: Vec::new(),
    })
}

/* ------------------------------ 记录读取与写回 ------------------------------ */

fn read_file_range(path: &Path, start: u64, len: u64) -> Result<Vec<u8>, AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    f.seek(SeekFrom::Start(start))
        .map_err(|e| AppError::io(format!("无法定位文件：{e}")))?;
    let mut buf = vec![0u8; len as usize];
    f.read_exact(&mut buf)
        .map_err(|e| AppError::io(format!("读取记录失败：{e}")))?;
    Ok(buf)
}

fn parse_fields_from_bytes(raw: &[u8], enc: &'static Encoding, delimiter: u8) -> Result<Vec<String>, AppError> {
    let text = decode_bytes_strict(raw, enc)?;
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    match rdr.records().next() {
        Some(Ok(rec)) => Ok(rec.iter().map(|s| s.to_string()).collect()),
        Some(Err(e)) => Err(AppError::parse_failed(format!("CSV 解析失败：{e}"))),
        None => Ok(Vec::new()),
    }
}

fn read_record_fields(path: &Path, a: &CsvAnalysis, row: u32) -> Result<Vec<String>, AppError> {
    let idx = row as usize;
    if idx >= a.offsets.len() {
        return Err(AppError::invalid_argument(format!("CSV 行号超出范围：{row}")));
    }
    let start = a.offsets[idx];
    let end = a.offsets.get(idx + 1).copied().unwrap_or(a.file_len);
    let raw = read_file_range(path, start, end - start)?;
    parse_fields_from_bytes(&raw, a.enc, a.delimiter)
}

fn encode_raw_text(text: &str, enc_name: &str) -> Result<Vec<u8>, AppError> {
    match enc_name {
        "UTF-8" => Ok(text.as_bytes().to_vec()),
        "UTF-16LE" | "UTF-16BE" => {
            let le = enc_name == "UTF-16LE";
            let mut out = Vec::with_capacity(text.len() * 2);
            for u in text.encode_utf16() {
                out.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
            }
            Ok(out)
        }
        "GB18030" => {
            if text.chars().any(|c| (c as u32) > 0xFFFF) {
                return Err(AppError::encoding_reason(
                    "当前编码（GB18030）无法表示部分字符，请改用 UTF-8 另存",
                    "unmappable",
                ));
            }
            let (cow, _, had_errors) = GB18030.encode(text);
            if had_errors {
                return Err(AppError::encoding_reason(
                    "当前编码（GB18030）无法表示部分字符，请改用 UTF-8 另存",
                    "unmappable",
                ));
            }
            Ok(cow.into_owned())
        }
        _ => Err(AppError::encoding_reason(
            "不支持的文本编码",
            "unsupportedEncoding",
        )),
    }
}

fn serialize_record(fields: &[String], delimiter: u8, newline: &str, had_terminator: bool) -> Result<String, AppError> {
    let mut wtr = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .terminator(csv::Terminator::Any(b'\n'))
        .from_writer(Vec::new());
    wtr.write_record(fields)
        .map_err(|e| AppError::save_failed(format!("序列化 CSV 记录失败：{e}")))?;
    let bytes = wtr
        .into_inner()
        .map_err(|e| AppError::save_failed(format!("序列化 CSV 记录失败：{e}")))?;
    let mut s = String::from_utf8(bytes)
        .map_err(|e| AppError::save_failed(format!("序列化 CSV 记录不是 UTF-8：{e}")))?;
    if had_terminator {
        s.pop(); // 去掉 csv 写入的 '\n'
        s.push_str(if newline == "crlf" { "\r\n" } else { "\n" });
    } else {
        while s.ends_with('\n') || s.ends_with('\r') {
            s.pop();
        }
    }
    Ok(s)
}

fn range_has_terminator(raw: &[u8], enc: &'static Encoding) -> bool {
    if enc == UTF_16LE {
        raw.len() >= 2
            && ((raw[raw.len() - 2] == b'\n' && raw[raw.len() - 1] == 0)
                || (raw[raw.len() - 2] == b'\r' && raw[raw.len() - 1] == 0))
    } else if enc == UTF_16BE {
        raw.len() >= 2
            && ((raw[0 + raw.len() - 2] == 0 && raw[raw.len() - 1] == b'\n')
                || (raw[raw.len() - 2] == 0 && raw[raw.len() - 1] == b'\r'))
    } else {
        raw.ends_with(b"\r") || raw.ends_with(b"\n")
    }
}

fn write_temp_and_validate(session: &CsvSession, target: &Path) -> Result<(tempfile::NamedTempFile, CsvAnalysis), AppError> {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.exists() {
        return Err(AppError::save_failed(format!("目标目录不存在：{}", parent.display())));
    }
    let a = &session.analysis;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| AppError::save_failed(format!("创建临时文件失败：{e}")))?;
    if a.bom {
        tmp.write_all(bom_prefix(&a.encoding))
            .map_err(|e| AppError::save_failed(format!("写入 BOM 失败：{e}")))?;
    }
    let src = File::open(&session.path).map_err(|e| AppError::io(format!("无法读取原文件：{e}")))?;
    let mut reader = BufReader::with_capacity(64 * 1024, src);
    reader
        .seek(SeekFrom::Start(a.bom_len))
        .map_err(|e| AppError::io(format!("无法定位原文件：{e}")))?;
    let mut raw = vec![0u8; 64 * 1024];
    for idx in 0..a.offsets.len() {
        let start = a.offsets[idx];
        let end = a.offsets.get(idx + 1).copied().unwrap_or(a.file_len);
        let len = end - start;
        if raw.len() < len as usize {
            raw.resize(len as usize, 0);
        }
        reader
            .read_exact(&mut raw[..len as usize])
            .map_err(|e| AppError::io(format!("读取原记录失败：{e}")))?;
        let raw_slice = &raw[..len as usize];
        let row = idx as u32;
        let modified = session.patches.range((row, 0)..=(row, u32::MAX)).next().is_some();
        if !modified {
            tmp.write_all(raw_slice)
                .map_err(|e| AppError::save_failed(format!("写入临时文件失败：{e}")))?;
            continue;
        }
        let mut fields = parse_fields_from_bytes(raw_slice, a.enc, a.delimiter)?;
        for ((_, col), value) in session.patches.range((row, 0)..=(row, u32::MAX)) {
            let c = *col as usize;
            if fields.len() <= c {
                fields.resize(c + 1, String::new());
            }
            fields[c] = value.clone();
        }
        let had_term = range_has_terminator(raw_slice, a.enc);
        let line = serialize_record(&fields, a.delimiter, &a.newline, had_term)?;
        let bytes = encode_raw_text(&line, &a.encoding)?;
        tmp.write_all(&bytes)
            .map_err(|e| AppError::save_failed(format!("写入临时文件失败：{e}")))?;
    }
    tmp.as_file()
        .sync_all()
        .map_err(|e| AppError::save_failed(format!("同步临时文件失败：{e}")))?;
    let tmp_path = tmp.path().to_path_buf();
    let validate_opts = session.forced_options();
    let analysis = analyze_file(&tmp_path, &validate_opts).map_err(|e| {
        AppError::csv_validation_failed(format!("写前 CSV 校验失败（无法重新解析）：{e}"))
    })?;
    if analysis.offsets.len() != a.offsets.len() {
        return Err(AppError::csv_validation_failed(format!(
            "写前 CSV 校验失败：记录数不一致（期望 {}，实际 {}）",
            a.offsets.len(),
            analysis.offsets.len()
        )));
    }
    if analysis.column_count != a.column_count {
        return Err(AppError::csv_validation_failed(format!(
            "写前 CSV 校验失败：列数不一致（期望 {}，实际 {}）",
            a.column_count, analysis.column_count
        )));
    }
    for ((row, col), expected) in &session.patches {
        let fields = read_record_fields(&tmp_path, &analysis, *row)?;
        let actual = fields.get(*col as usize).map(String::as_str).unwrap_or("");
        if actual != expected {
            return Err(AppError::csv_validation_failed(format!(
                "写前 CSV 校验失败：单元格 ({row},{col}) 回读值不一致"
            )));
        }
    }
    // 抽样未修改记录对比原文件与临时文件。
    let mut sample_rows: Vec<u32> = Vec::new();
    if !a.offsets.is_empty() {
        let candidates = [0u32, (a.offsets.len() / 2) as u32, (a.offsets.len() - 1) as u32];
        for c in candidates {
            if !session.patches.contains_key(&(c, 0))
                && !session.patches.range((c, 0)..=(c, u32::MAX)).next().is_some()
                && !sample_rows.contains(&c)
            {
                sample_rows.push(c);
            }
        }
    }
    for row in sample_rows {
        let old_fields = read_record_fields(&session.path, a, row)?;
        let new_fields = read_record_fields(&tmp_path, &analysis, row)?;
        if old_fields != new_fields {
            return Err(AppError::csv_validation_failed(format!(
                "写前 CSV 校验失败：抽样未改记录第 {row} 行内容不一致"
            )));
        }
    }
    Ok((tmp, analysis))
}

impl CsvEditStore {
    pub fn open(&self, doc_key: &str, path: &Path, options: CsvOpenOptions) -> Result<CsvOpenResult, AppError> {
        let analysis = analyze_file(path, &options)?;
        let session = CsvSession {
            session_id: crate::new_id(),
            doc_key: doc_key.to_string(),
            path: path.to_path_buf(),
            analysis,
            patches: BTreeMap::new(),
        };
        let result = session.open_result();
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= MAX_SESSIONS {
            guard.pop_front();
        }
        guard.push_back(session);
        Ok(result)
    }

    pub fn doc_key(&self, session_id: &str) -> Result<String, AppError> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .find(|s| s.session_id == session_id)
            .map(|s| s.doc_key.clone())
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))
    }

    pub fn read_window(
        &self,
        session_id: &str,
        row_start: u32,
        row_count: u32,
        col_start: Option<u32>,
        col_count: Option<u32>,
    ) -> Result<CsvWindow, AppError> {
        if row_count > MAX_WINDOW_ROWS {
            return Err(AppError::invalid_argument(format!(
                "单次窗口请求行数过多（上限 {MAX_WINDOW_ROWS}）"
            )));
        }
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = guard
            .iter()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))?;
        let a = &s.analysis;
        let total_rows = a.offsets.len() as u32;
        if row_start > total_rows {
            return Err(AppError::invalid_argument(format!(
                "rowStart 超出记录总数：{row_start} > {total_rows}"
            )));
        }
        let c_start = col_start.unwrap_or(0);
        if c_start > a.column_count {
            return Err(AppError::invalid_argument(format!(
                "colStart 超出列总数：{c_start} > {}",
                a.column_count
            )));
        }
        let c_end = match col_count {
            Some(n) => c_start.saturating_add(n).min(a.column_count),
            None => a.column_count,
        };
        let r_end = row_start.saturating_add(row_count).min(total_rows);
        let mut rows = Vec::with_capacity((r_end - row_start) as usize);
        for r in row_start..r_end {
            let mut fields = read_record_fields(&s.path, a, r)?;
            for ((_, col), value) in s.patches.range((r, 0)..=(r, u32::MAX)) {
                let c = *col as usize;
                if fields.len() <= c {
                    fields.resize(c + 1, String::new());
                }
                fields[c] = value.clone();
            }
            let mut out = Vec::with_capacity((c_end - c_start) as usize);
            for c in c_start..c_end {
                out.push(fields.get(c as usize).cloned().unwrap_or_default());
            }
            rows.push(out);
        }
        Ok(CsvWindow { row_start, rows })
    }

    pub fn apply_patches(&self, session_id: &str, patches: &[CsvPatch]) -> Result<CsvApplyResult, AppError> {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = guard
            .iter_mut()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))?;
        if !s.analysis.editable {
            let msg = match s.analysis.read_only_reason.as_deref() {
                Some("largeFile") => "CSV 文件超过编辑软阈值，仅支持只读浏览",
                Some("attribute") | Some("permission") => "文件为只读，无法编辑",
                _ => "当前 CSV 不可编辑",
            };
            return Err(AppError::read_only(msg));
        }
        let total_rows = s.analysis.offsets.len() as u32;
        let total_cols = s.analysis.column_count;
        // 先整批校验，避免部分生效。
        let mut resolved: Vec<(u32, u32, String)> = Vec::with_capacity(patches.len());
        for p in patches {
            if p.row >= total_rows || p.col >= total_cols {
                return Err(AppError::invalid_argument(format!(
                    "补丁坐标越界：({}, {})，表格为 {total_rows}×{total_cols}",
                    p.row, p.col
                )));
            }
            let clear = p.clear.unwrap_or(false);
            let value = if clear {
                if p.value.is_some() {
                    return Err(AppError::invalid_argument("clear=true 时不能同时提供 value"));
                }
                String::new()
            } else {
                p.value
                    .clone()
                    .ok_or_else(|| AppError::invalid_argument("补丁必须提供 value 或 clear=true"))?
            };
            resolved.push((p.row, p.col, value));
        }
        let mut changed = Vec::with_capacity(resolved.len());
        for (row, col, value) in resolved {
            s.patches.insert((row, col), value.clone());
            changed.push(CsvChangedCell { row, col, value });
        }
        Ok(CsvApplyResult {
            applied: changed.len(),
            changed,
        })
    }

    pub fn save_as(
        &self,
        session_id: &str,
        target_path: &Path,
        overwrite_existing: bool,
    ) -> Result<CsvSaveResult, AppError> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = guard
            .iter()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))?;
        if target_path.exists() && !overwrite_existing {
            return Err(AppError::target_exists(target_path.to_string_lossy().to_string()));
        }
        if let (Ok(a), Ok(b)) = (std::fs::canonicalize(&s.path), std::fs::canonicalize(target_path)) {
            if a == b {
                return Err(AppError::save_failed("另存为不能覆盖当前文件，请使用覆盖保存"));
            }
        }
        let (tmp, analysis) = write_temp_and_validate(s, target_path)?;
        if target_path.exists() && !overwrite_existing {
            return Err(AppError::target_exists(target_path.to_string_lossy().to_string()));
        }
        tmp.persist(target_path).map_err(|e| {
            AppError::save_failed(format!("替换目标文件失败：{}", e.error))
        })?;
        Ok(CsvSaveResult {
            target_path: target_path.to_string_lossy().to_string(),
            fingerprint: analysis.fingerprint,
            backup_path: None,
            validated: true,
            warnings: s.analysis.warnings.clone(),
        })
    }

    pub fn overwrite(
        &self,
        session_id: &str,
        expected_fingerprint: &str,
        app_data_dir: &Path,
        doc_key: &str,
    ) -> Result<CsvSaveResult, AppError> {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = guard
            .iter_mut()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))?;
        if !s.analysis.editable {
            let msg = match s.analysis.read_only_reason.as_deref() {
                Some("largeFile") => "CSV 文件超过编辑软阈值，无法覆盖保存",
                _ => "文件为只读，无法写回原件",
            };
            return Err(AppError::read_only(msg));
        }
        if file_is_readonly(&s.path).read_only {
            return Err(AppError::read_only("文件为只读，无法写回原件"));
        }
        let disk_fp = file_fingerprint_streaming(&s.path)?;
        if disk_fp != expected_fingerprint || disk_fp != s.analysis.fingerprint {
            return Err(AppError::conflict(disk_fp));
        }
        let disk_bytes = std::fs::read(&s.path)
            .map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
        let backup = backup_current_file(app_data_dir, doc_key, &disk_bytes)?;
        let (tmp, analysis) = write_temp_and_validate(s, &s.path)?;
        tmp.persist(&s.path)
            .map_err(|e| AppError::save_failed(format!("替换目标文件失败：{}", e.error)))?;
        record_self_write(&s.path, doc_key, &analysis.fingerprint);
        // 写回后刷新会话，继续使用同一 sessionId 时窗口仍准确。
        let opts = s.forced_options();
        let fresh = analyze_file(&s.path, &opts)?;
        s.analysis = fresh;
        s.patches.clear();
        Ok(CsvSaveResult {
            target_path: s.path.to_string_lossy().to_string(),
            fingerprint: analysis.fingerprint,
            backup_path: Some(backup.to_string_lossy().to_string()),
            validated: true,
            warnings: s.analysis.warnings.clone(),
        })
    }

    pub fn close(&self, session_id: &str) -> Result<(), AppError> {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let pos = guard
            .iter()
            .position(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::not_found(format!("CSV 会话不存在：{session_id}")))?;
        guard.remove(pos);
        Ok(())
    }
}

/* ------------------------------ 书库预览 / FTS 文本单元 ------------------------------ */

/// 书库预览：只读取前 `limit` 条记录，不构建整表索引。
pub fn preview_rows(path: &Path, limit: usize) -> Result<Vec<Vec<String>>, AppError> {
    let meta = probe_file(path, &CsvOpenOptions::default())?;
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取预览文件：{e}")))?;
    f.seek(SeekFrom::Start(meta.bom_len))
        .map_err(|e| AppError::io(format!("无法定位预览文件：{e}")))?;
    let reader = DecodeReader::new(f, meta.enc);
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(meta.delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(reader);
    let mut rows = Vec::new();
    for rec in rdr.records().take(limit.max(1)) {
        let rec = rec.map_err(|e| AppError::parse_failed(format!("CSV 预览解析失败：{e}")))?;
        rows.push(rec.iter().map(|s| s.to_string()).collect());
    }
    Ok(rows)
}

/// FTS5 索引：按行块（每块 50 条记录）生成文本单元，locator 为 0 基 `CsvAnchor`。
pub fn text_units_from_csv(bytes: &[u8]) -> Result<Vec<crate::text_source::TextUnit>, AppError> {
    let decoded = quire_core::decode_text(bytes);
    let sample: String = decoded.text.chars().take(32 * 1024).collect();
    let delim = detect_delimiter(&sample);
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delim)
        .has_headers(false)
        .flexible(true)
        .from_reader(decoded.text.as_bytes());
    let mut units = Vec::new();
    let mut row = 0usize;
    let mut chunk_rows: Vec<String> = Vec::new();
    let mut chunk_start = 0usize;
    let flush = |units: &mut Vec<crate::text_source::TextUnit>,
                 chunk_rows: &mut Vec<String>,
                 chunk_start: usize,
                 row_end: usize| {
        if chunk_rows.is_empty() {
            return;
        }
        let body = chunk_rows.join("\n");
        let anchor = crate::Anchor::Csv {
            row: chunk_start as u32,
            col: 0,
            row_end: Some(row_end as u32),
            col_end: None,
        };
        units.push(crate::text_source::TextUnit {
            unit_kind: "csvRows".to_string(),
            unit_index: units.len() as u32,
            locator: serde_json::to_value(anchor).unwrap_or(serde_json::Value::Null),
            body,
            page_only: false,
        });
        chunk_rows.clear();
    };
    for rec in rdr.records() {
        let rec = rec.map_err(|e| AppError::parse_failed(format!("CSV 索引解析失败：{e}")))?;
        if chunk_rows.is_empty() {
            chunk_start = row;
        }
        let joined: Vec<String> = rec.iter().map(|s| s.replace(['\r', '\n'], " ")).collect();
        chunk_rows.push(joined.join(" | "));
        row += 1;
        if chunk_rows.len() >= FTS_CHUNK_ROWS {
            flush(&mut units, &mut chunk_rows, chunk_start, row - 1);
        }
    }
    flush(&mut units, &mut chunk_rows, chunk_start, row.saturating_sub(1));
    Ok(units)
}