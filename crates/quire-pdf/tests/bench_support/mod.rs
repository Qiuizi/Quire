//! M1-T5 纯 Rust PDF 压测核心（示例 `pdf_bench` 与 `tests/bench_smoke.rs` 共用）。
//!
//! 该文件通过 `#[path]` 同时编入示例与集成测试，因此只使用 `quire-pdf` 的公开 API
//! 以及 dev-dependencies（`unicode-normalization`、`serde_json`）。

#![allow(dead_code)]

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use quire_core::{AppError, DocId, ErrorCode, QuireLimits, Rev};
use quire_pdf::engine::{
    BitmapFormat, EngineId, OutlineItem, PdfEngine, RenderBudget, RenderRequest, Rotation,
    TextSource,
};
use quire_pdf::render_pool::Priority;
use quire_pdf::{PureRustPdfEngine, RenderJobContext, RenderPool};
use serde::{Deserialize, Serialize};

/* ------------------------------ 文本 / 准确率 ------------------------------ */

/// 统一做 Unicode NFKC 归一化并去掉空白，用于文本准确率与标题比较。
pub fn normalize_text(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    text.nfkc().filter(|c| !c.is_whitespace()).collect()
}

/// 字符级编辑距离（Levenshtein）。
pub fn char_edit_distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            let del = prev[j + 1] + 1;
            let ins = cur[j] + 1;
            let sub = prev[j] + cost;
            cur[j + 1] = del.min(ins).min(sub);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 文本字符准确率：NFKC + 去空白后按字符编辑距离计算 `1 - 距离 / 标注长度`。
///
/// 完全一致为 `1.0`；标注为空且提取为空返回 `1.0`，标注为空但提取非空返回 `0.0`。
pub fn text_accuracy(expected: &str, actual: &str) -> f64 {
    let expected = normalize_text(expected);
    let actual = normalize_text(actual);
    if expected.is_empty() {
        return if actual.is_empty() { 1.0 } else { 0.0 };
    }
    let distance = char_edit_distance(&expected, &actual);
    let len = expected.chars().count() as f64;
    1.0 - (distance as f64 / len)
}

/// 阅读顺序正确率：按页给出的期望段落顺序，在提取出的 `plainText`（NFKC 去空白后）
/// 中按顺序查找；返回按期望段落数加权的命中比例。没有标注时返回 `None`。
pub fn reading_order_accuracy(expected_pages: &[Vec<String>], actual_pages: &[String]) -> Option<f64> {
    let total: usize = expected_pages
        .iter()
        .map(|paras| paras.iter().filter(|p| !normalize_text(p).is_empty()).count())
        .sum();
    if total == 0 {
        return None;
    }
    let mut matched = 0usize;
    for (page_idx, paras) in expected_pages.iter().enumerate() {
        let actual_norm = actual_pages
            .get(page_idx)
            .map(|s| normalize_text(s))
            .unwrap_or_default();
        let mut cursor = 0usize;
        for para in paras {
            let needle = normalize_text(para);
            if needle.is_empty() {
                continue;
            }
            if let Some(pos) = actual_norm[cursor..].find(&needle) {
                matched += 1;
                cursor += pos + needle.len();
            }
        }
    }
    Some(matched as f64 / total as f64)
}

/// 无法映射字形比例：`PageTextLayer` 只暴露每页布尔标记，因此按「被标记页面的字符数 /
/// 总字符数」估算；若整个文档没有文字（纯扫描页），退化为被标记页数 / 总页数。
pub fn unmapped_glyph_ratio(layers: &[quire_pdf::engine::PageTextLayer]) -> Option<f64> {
    if layers.is_empty() {
        return None;
    }
    let mut total_chars = 0usize;
    let mut flagged_chars = 0usize;
    let mut flagged_pages = 0usize;
    for layer in layers {
        let chars = layer.plain_text.chars().count();
        total_chars += chars;
        if layer.had_unmapped_glyphs {
            flagged_pages += 1;
            flagged_chars += chars;
        }
    }
    if total_chars > 0 {
        Some(flagged_chars as f64 / total_chars as f64)
    } else {
        Some(flagged_pages as f64 / layers.len() as f64)
    }
}

/* ------------------------------ 大纲标注与对比 ------------------------------ */

/// 标注文件中的一个期望大纲项（`page` 为 0 基页码；`None` 表示期望无法解析目标）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpectedOutline {
    pub title: String,
    #[serde(default = "default_level")]
    pub level: u32,
    #[serde(default)]
    pub page: Option<u32>,
}

fn default_level() -> u32 {
    1
}

/// 每个样本一个的标注 JSON（字段均为可选，但数组缺省为空）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelFile {
    #[serde(default)]
    pub sample_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    /// 按页的期望文本。
    #[serde(default)]
    pub expected_text: Vec<String>,
    /// 按页的期望段落顺序。
    #[serde(default)]
    pub expected_reading_order: Vec<Vec<String>>,
    /// 期望大纲（顺序即深度优先先序）。
    #[serde(default)]
    pub expected_outline: Vec<ExpectedOutline>,
    /// S7 / S4 期望的错误码（如 `PARSE_FAILED`、`UNSUPPORTED_FORMAT`、`FILE_TOO_LARGE`）。
    #[serde(default)]
    pub expected_error: Option<String>,
    /// 可选的错误细节原因（如 `encrypted`）。
    #[serde(default)]
    pub expected_error_reason: Option<String>,
    /// 该样本的备注（不参与判定）。
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlatOutline {
    pub title: String,
    pub level: u32,
    pub page: Option<u32>,
}

/// 大纲树按先序展开，根节点 `level = 1`。
pub fn flatten_outline(items: &[OutlineItem]) -> Vec<FlatOutline> {
    fn walk(items: &[OutlineItem], level: u32, out: &mut Vec<FlatOutline>) {
        for item in items {
            out.push(FlatOutline {
                title: item.title.clone(),
                level,
                page: item.page,
            });
            walk(&item.children, level + 1, out);
        }
    }
    let mut out = Vec::new();
    walk(items, 1, &mut out);
    out
}

fn lcs_len(a: &[String], b: &[String]) -> usize {
    let mut prev = vec![0usize; b.len() + 1];
    let mut cur = vec![0usize; b.len() + 1];
    for x in a {
        cur[0] = 0;
        for (j, y) in b.iter().enumerate() {
            cur[j + 1] = if x == y {
                prev[j] + 1
            } else {
                prev[j + 1].max(cur[j])
            };
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 大纲标题正确率：期望与提取标题（NFKC 去空白）做顺序保持的 LCS，除以较长序列长度
/// （多出来的错误条目会扣分）。没有标注时返回 `None`。
pub fn outline_title_accuracy(expected: &[ExpectedOutline], actual: &[OutlineItem]) -> Option<f64> {
    if expected.is_empty() {
        return None;
    }
    let flat = flatten_outline(actual);
    let e: Vec<String> = expected.iter().map(|x| normalize_text(&x.title)).collect();
    let a: Vec<String> = flat.iter().map(|x| normalize_text(&x.title)).collect();
    let lcs = lcs_len(&e, &a);
    let denom = e.len().max(a.len()).max(1);
    Some(lcs as f64 / denom as f64)
}

/// 层级是否正确：条目数量一致、每项展开层级与标注一致。没有标注时返回 `None`。
pub fn outline_levels_correct(expected: &[ExpectedOutline], actual: &[OutlineItem]) -> Option<bool> {
    if expected.is_empty() {
        return None;
    }
    let flat = flatten_outline(actual);
    if flat.len() != expected.len() {
        return Some(false);
    }
    Some(
        flat.iter()
            .zip(expected.iter())
            .all(|(a, e)| a.level == e.level.max(1)),
    )
}

/// 大纲跳转页码正确率：按先序逐项比较 0 基页码；长度不一致的部分按错误计。
pub fn outline_page_accuracy(expected: &[ExpectedOutline], actual: &[OutlineItem]) -> Option<f64> {
    if expected.is_empty() {
        return None;
    }
    let flat = flatten_outline(actual);
    let total = expected.len().max(flat.len()).max(1);
    let mut matched = 0usize;
    for (e, a) in expected.iter().zip(flat.iter()) {
        let ok = match e.page {
            Some(page) => a.page == Some(page),
            None => a.page.is_none(),
        };
        if ok {
            matched += 1;
        }
    }
    Some(matched as f64 / total as f64)
}

/* ------------------------------ 阈值判定 ------------------------------ */

/// 单个指标的判定档位：`Pass` / `Watch` / `Fallback` / `notMeasured`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Verdict {
    #[serde(rename = "Pass")]
    Pass,
    #[serde(rename = "Watch")]
    Watch,
    #[serde(rename = "Fallback")]
    Fallback,
    #[serde(rename = "notMeasured")]
    NotMeasured,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::Pass => "Pass",
            Verdict::Watch => "Watch",
            Verdict::Fallback => "Fallback",
            Verdict::NotMeasured => "notMeasured",
        }
    }
}

/// 报告里的全部指标判定。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricVerdicts {
    pub first_screen: Verdict,
    pub cache_hit_turn: Verdict,
    pub peak_memory: Verdict,
    pub memory_growth_200_turns: Verdict,
    pub text_accuracy: Verdict,
    pub reading_order_accuracy: Verdict,
    pub unmapped_glyph_ratio: Verdict,
    pub outline_title_accuracy: Verdict,
    pub outline_jump_page_accuracy: Verdict,
    pub panic_leak: Verdict,
    pub malformed_handling: Verdict,
    pub main_thread_block: Verdict,
}

impl MetricVerdicts {
    pub fn all_not_measured() -> Self {
        Self {
            first_screen: Verdict::NotMeasured,
            cache_hit_turn: Verdict::NotMeasured,
            peak_memory: Verdict::NotMeasured,
            memory_growth_200_turns: Verdict::NotMeasured,
            text_accuracy: Verdict::NotMeasured,
            reading_order_accuracy: Verdict::NotMeasured,
            unmapped_glyph_ratio: Verdict::NotMeasured,
            outline_title_accuracy: Verdict::NotMeasured,
            outline_jump_page_accuracy: Verdict::NotMeasured,
            panic_leak: Verdict::Pass,
            malformed_handling: Verdict::NotMeasured,
            main_thread_block: Verdict::NotMeasured,
        }
    }
}

/// 首屏渲染耗时：Pass p50 ≤ 300ms 且 p95 ≤ 800ms；Watch p95 ≤ 1500ms；Fallback p95 > 1500ms
/// 或任意常见样本首屏 > 3000ms。
pub fn first_screen_verdict(p50_ms: f64, p95_ms: f64, max_ms: f64) -> Verdict {
    if p95_ms > 1500.0 || max_ms > 3000.0 {
        Verdict::Fallback
    } else if p50_ms <= 300.0 && p95_ms <= 800.0 {
        Verdict::Pass
    } else {
        Verdict::Watch
    }
}

/// 缓存命中翻页：Pass p95 ≤ 50ms；Watch ≤ 150ms；Fallback > 150ms。
pub fn cache_hit_turn_verdict(p95_ms: f64) -> Verdict {
    if p95_ms <= 50.0 {
        Verdict::Pass
    } else if p95_ms <= 150.0 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 连续翻页 200 次后的内存增长比例：Pass ≤ 10%；Watch ≤ 25%；Fallback > 25%。
pub fn memory_growth_verdict(ratio: f64) -> Verdict {
    if ratio <= 0.10 {
        Verdict::Pass
    } else if ratio <= 0.25 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// S4 峰值内存：Pass ≤ 快照字节 × 2 + 1 GiB；超出但稳定为 Watch；持续增长为 Fallback。
pub fn peak_memory_verdict(peak_bytes: u64, snapshot_bytes: u64, stable: bool) -> Verdict {
    const GIB: u64 = 1024 * 1024 * 1024;
    let bound = snapshot_bytes.saturating_mul(2).saturating_add(GIB);
    if peak_bytes <= bound {
        Verdict::Pass
    } else if stable {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 中文文本字符准确率：Pass ≥ 98%；Watch ≥ 95%；Fallback < 95%。
pub fn text_accuracy_verdict(accuracy: f64) -> Verdict {
    if accuracy >= 0.98 {
        Verdict::Pass
    } else if accuracy >= 0.95 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 阅读顺序正确率：Pass ≥ 95%；Watch ≥ 90%；Fallback < 90%。
pub fn reading_order_verdict(accuracy: f64) -> Verdict {
    if accuracy >= 0.95 {
        Verdict::Pass
    } else if accuracy >= 0.90 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 无法映射字形比例：Pass ≤ 1%；Watch ≤ 5%；Fallback > 5%。
pub fn unmapped_ratio_verdict(ratio: f64) -> Verdict {
    if ratio <= 0.01 {
        Verdict::Pass
    } else if ratio <= 0.05 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 大纲标题正确率 + 层级：Pass ≥ 98% 且层级正确；Watch ≥ 95%；其余（含层级错乱）Fallback。
pub fn outline_title_verdict(title_accuracy: f64, levels_correct: bool) -> Verdict {
    if !levels_correct {
        Verdict::Fallback
    } else if title_accuracy >= 0.98 {
        Verdict::Pass
    } else if title_accuracy >= 0.95 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 大纲跳转页码正确率：Pass ≥ 99%；Watch ≥ 97%；Fallback < 97%。
pub fn outline_page_verdict(accuracy: f64) -> Verdict {
    if accuracy >= 0.99 {
        Verdict::Pass
    } else if accuracy >= 0.97 {
        Verdict::Watch
    } else {
        Verdict::Fallback
    }
}

/// 崩溃 / panic 泄漏：0 次 Pass，任何一次 Fallback。
pub fn panic_verdict(panic_count: u32) -> Verdict {
    if panic_count == 0 {
        Verdict::Pass
    } else {
        Verdict::Fallback
    }
}

/// 畸形文件处理：全部返回明确错误码且未超时为 Pass，否则 Fallback；没有 S7 样本为 notMeasured。
pub fn malformed_verdict(all_handled: Option<bool>) -> Verdict {
    match all_handled {
        Some(true) => Verdict::Pass,
        Some(false) => Verdict::Fallback,
        None => Verdict::NotMeasured,
    }
}

/// 总体结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Conclusion {
    #[serde(rename = "Go")]
    Go,
    #[serde(rename = "局部兜底")]
    LocalFallback,
    #[serde(rename = "建议评估 PDFium")]
    EvaluatePdfium,
}

impl Conclusion {
    pub fn as_str(self) -> &'static str {
        match self {
            Conclusion::Go => "Go",
            Conclusion::LocalFallback => "局部兜底",
            Conclusion::EvaluatePdfium => "建议评估 PDFium",
        }
    }
}

/// 结论规则：
/// - 建议评估 PDFium：任何崩溃 / 畸形文件卡死或错误、首屏 / 内存持续增长 / 文本准确率 /
///   无法映射字形比例落到 Fallback，或 S5 频繁 RENDER_TIMEOUT；
/// - 局部兜底：只有文本处于 Watch（95–98%，已由 lopdf 文本兜底）、阅读顺序 / 大纲未达 Pass；
/// - Go：性能与内存全部 Pass 或仅 Watch（需优化方案），文本 / 阅读顺序 / 大纲均 Pass。
pub fn overall_conclusion(verdicts: &MetricVerdicts, s5_frequent_timeout: bool) -> Conclusion {
    let pdfium_triggers = [
        verdicts.panic_leak,
        verdicts.first_screen,
        verdicts.peak_memory,
        verdicts.memory_growth_200_turns,
        verdicts.text_accuracy,
        verdicts.unmapped_glyph_ratio,
        verdicts.malformed_handling,
    ];
    if s5_frequent_timeout || pdfium_triggers.iter().any(|v| *v == Verdict::Fallback) {
        return Conclusion::EvaluatePdfium;
    }
    let needs_local = [
        verdicts.text_accuracy,
        verdicts.reading_order_accuracy,
        verdicts.outline_title_accuracy,
        verdicts.outline_jump_page_accuracy,
    ]
    .iter()
    .any(|v| matches!(v, Verdict::Watch | Verdict::Fallback))
        || verdicts.unmapped_glyph_ratio == Verdict::Watch;
    if needs_local {
        Conclusion::LocalFallback
    } else {
        Conclusion::Go
    }
}

/// 最近秩百分位（`p` 取 0–100）；空切片返回 `None`。
pub fn percentile(values: &[f64], p: f64) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p = p.clamp(0.0, 100.0);
    let rank = ((p / 100.0) * sorted.len() as f64).ceil().max(1.0) as usize;
    let idx = rank.saturating_sub(1).min(sorted.len() - 1);
    Some(sorted[idx])
}

/* ------------------------------ 系统信息 ------------------------------ */

#[cfg(windows)]
mod sysmem {
    use std::ffi::c_void;

    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }

    unsafe extern "system" {
        fn K32GetProcessMemoryInfo(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
        fn GetCurrentProcess() -> *mut c_void;
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }

    /// 返回 `(WorkingSetSize, PeakWorkingSetSize)`。
    pub fn process_memory() -> Option<(u64, u64)> {
        let mut counters = ProcessMemoryCounters {
            cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
            page_fault_count: 0,
            peak_working_set_size: 0,
            working_set_size: 0,
            quota_peak_paged_pool_usage: 0,
            quota_paged_pool_usage: 0,
            quota_peak_non_paged_pool_usage: 0,
            quota_non_paged_pool_usage: 0,
            pagefile_usage: 0,
            peak_pagefile_usage: 0,
        };
        let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
        if ok == 0 {
            None
        } else {
            Some((
                counters.working_set_size as u64,
                counters.peak_working_set_size as u64,
            ))
        }
    }

    pub fn total_physical_memory() -> Option<u64> {
        let mut status = MemoryStatusEx {
            length: std::mem::size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 0,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 {
            None
        } else {
            Some(status.total_phys)
        }
    }
}

#[cfg(target_os = "linux")]
mod sysmem {
    fn read_kb(field: &str) -> Option<u64> {
        let status = std::fs::read_to_string("/proc/self/status").ok()?;
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix(field) {
                let rest = rest.trim_start_matches(':').trim();
                let number = rest.split_whitespace().next()?;
                return number.parse::<u64>().ok().map(|kb| kb * 1024);
            }
        }
        None
    }

    pub fn process_memory() -> Option<(u64, u64)> {
        let rss = read_kb("VmRSS")?;
        let peak = read_kb("VmHWM").unwrap_or(rss);
        Some((rss, peak))
    }

    pub fn total_physical_memory() -> Option<u64> {
        let status = std::fs::read_to_string("/proc/meminfo").ok()?;
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                let kb = rest.trim().split_whitespace().next()?.parse::<u64>().ok()?;
                return Some(kb * 1024);
            }
        }
        None
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod sysmem {
    pub fn process_memory() -> Option<(u64, u64)> {
        None
    }
    pub fn total_physical_memory() -> Option<u64> {
        None
    }
}

/// 当前进程 `(workingSet, peakWorkingSet)` 字节数；取不到返回 `None`（报告中为 `null`）。
pub fn process_memory_bytes() -> Option<(u64, u64)> {
    sysmem::process_memory()
}

fn cpu_info() -> String {
    #[cfg(windows)]
    if let Ok(id) = std::env::var("PROCESSOR_IDENTIFIER") {
        if !id.trim().is_empty() {
            return id;
        }
    }
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);
    format!("unknown (logical cores: {cores})")
}

/* ------------------------------ 报告结构 ------------------------------ */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    pub os: String,
    pub arch: String,
    pub cpu: String,
    pub total_memory_bytes: Option<u64>,
    pub process_rss_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleReport {
    pub sample_id: String,
    pub category: String,
    pub engine: String,
    pub file: String,
    pub size_bytes: u64,
    /// `ok` | `expectedError` | `error` | `panic`
    pub status: String,
    pub error_code: Option<String>,
    pub error_reason: Option<String>,
    pub error_message: Option<String>,
    pub expected_error: Option<String>,
    pub expected_error_matched: Option<bool>,
    pub handled_as_expected: bool,
    pub panic_count: u32,
    pub page_count: u32,
    pub per_page_render_ms: Vec<f64>,
    pub first_screen_ms: Option<f64>,
    pub cache_hit_turn_p95_ms: Option<f64>,
    pub peak_memory_bytes: Option<u64>,
    pub memory_growth_ratio_200_turns: Option<f64>,
    pub text_accuracy: Option<f64>,
    pub reading_order_accuracy: Option<f64>,
    pub unmapped_glyph_ratio: Option<f64>,
    pub outline_title_accuracy: Option<f64>,
    pub outline_levels_correct: Option<bool>,
    pub outline_jump_page_accuracy: Option<f64>,
    pub scheme_a_total_ms: Option<f64>,
    pub scheme_b_total_ms: Option<f64>,
    pub hayro_session_rebuilds: u64,
    pub elapsed_ms: f64,
    pub verdicts: MetricVerdicts,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub sample_count: usize,
    pub ok_sample_count: usize,
    pub expected_error_sample_count: usize,
    pub first_screen_p50_ms: Option<f64>,
    pub first_screen_p95_ms: Option<f64>,
    pub first_screen_max_ms: Option<f64>,
    pub cache_hit_turn_p95_ms: Option<f64>,
    pub memory_peak_bytes: Option<u64>,
    pub memory_growth_ratio_200_turns: Option<f64>,
    pub text_accuracy: Option<f64>,
    pub reading_order_accuracy: Option<f64>,
    pub unmapped_glyph_ratio: Option<f64>,
    pub outline_title_accuracy: Option<f64>,
    pub outline_levels_correct: Option<bool>,
    pub outline_jump_page_accuracy: Option<f64>,
    pub scheme_a_total_ms: Option<f64>,
    pub scheme_b_total_ms: Option<f64>,
    pub hayro_session_rebuilds: u64,
    pub panic_count: u32,
    /// 纯后端压测无法测量主线程阻塞，固定为 `notMeasured`（绝不填 0）。
    pub main_thread_block: String,
    pub verdicts: MetricVerdicts,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overall {
    pub conclusion: Conclusion,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchReport {
    pub schema_version: u32,
    pub generated_at_unix_secs: u64,
    pub engine: String,
    pub build_mode: String,
    pub environment: EnvironmentInfo,
    pub samples_dir: String,
    pub labels_dir: Option<String>,
    pub main_thread_block: String,
    pub samples: Vec<SampleReport>,
    pub covered_categories: Vec<String>,
    pub missing_categories: Vec<String>,
    pub summary: Summary,
    pub overall: Overall,
    pub notes: Vec<String>,
}

pub const ALL_CATEGORIES: [&str; 8] = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"];

/// 压测选项。
#[derive(Debug, Clone)]
pub struct BenchOptions {
    pub samples_dir: PathBuf,
    pub labels_dir: Option<PathBuf>,
    pub limits: QuireLimits,
    pub max_samples: Option<usize>,
    /// 是否执行连续翻页 200 次（烟测与正式压测均默认开启）。
    pub run_200_turns: bool,
}

impl BenchOptions {
    pub fn new(samples_dir: impl Into<PathBuf>) -> Self {
        Self {
            samples_dir: samples_dir.into(),
            labels_dir: None,
            limits: QuireLimits::default(),
            max_samples: None,
            run_200_turns: true,
        }
    }
}

struct SampleInput {
    sample_id: String,
    category: String,
    file: PathBuf,
    label: Option<LabelFile>,
}

fn infer_category(sample_id: &str, label: &Option<LabelFile>) -> String {
    if let Some(label) = label {
        if let Some(cat) = &label.category {
            if !cat.trim().is_empty() {
                return cat.trim().to_string();
            }
        }
    }
    let head = sample_id.split(['-', '_', '.']).next().unwrap_or("");
    let upper = head.to_ascii_uppercase();
    if ALL_CATEGORIES.contains(&upper.as_str()) {
        upper
    } else {
        "unclassified".to_string()
    }
}

fn discover_inputs(options: &BenchOptions) -> Result<Vec<SampleInput>, String> {
    let read_dir = std::fs::read_dir(&options.samples_dir)
        .map_err(|e| format!("无法读取样本目录 {}：{e}", options.samples_dir.display()))?;
    let mut files: Vec<PathBuf> = Vec::new();
    for entry in read_dir {
        let entry = entry.map_err(|e| format!("读取样本目录失败：{e}"))?;
        let path = entry.path();
        if path.is_file()
            && path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false)
        {
            files.push(path);
        }
    }
    files.sort();
    if let Some(max) = options.max_samples {
        files.truncate(max);
    }
    let mut inputs = Vec::new();
    for file in files {
        let stem = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sample")
            .to_string();
        let label_path = options
            .labels_dir
            .as_ref()
            .map(|dir| dir.join(format!("{stem}.json")));
        let mut label = match label_path {
            Some(path) if path.is_file() => {
                let raw = std::fs::read_to_string(&path)
                    .map_err(|e| format!("读取标注 {} 失败：{e}", path.display()))?;
                let parsed: LabelFile = serde_json::from_str(&raw)
                    .map_err(|e| format!("解析标注 {} 失败：{e}", path.display()))?;
                Some(parsed)
            }
            _ => None,
        };
        let sample_id = label
            .as_ref()
            .and_then(|l| l.sample_id.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| stem.clone());
        if let Some(l) = label.as_mut() {
            if l.sample_id.is_none() {
                l.sample_id = Some(sample_id.clone());
            }
        }
        let category = infer_category(&sample_id, &label);
        inputs.push(SampleInput {
            sample_id,
            category,
            file,
            label,
        });
    }
    Ok(inputs)
}

fn ms_between(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn error_code_str(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::FileTooLarge => "FILE_TOO_LARGE",
        ErrorCode::UnsupportedFormat => "UNSUPPORTED_FORMAT",
        ErrorCode::ParseFailed => "PARSE_FAILED",
        ErrorCode::RenderTimeout => "RENDER_TIMEOUT",
        ErrorCode::BudgetExceeded => "BUDGET_EXCEEDED",
        ErrorCode::SnapshotGone => "SNAPSHOT_GONE",
        ErrorCode::RenderCancelled => "RENDER_CANCELLED",
        ErrorCode::IoError => "IO_ERROR",
        ErrorCode::EncodingError => "ENCODING_ERROR",
        ErrorCode::InvalidArgument => "INVALID_ARGUMENT",
        ErrorCode::Conflict => "CONFLICT",
        ErrorCode::SaveFailed => "SAVE_FAILED",
        ErrorCode::ReadOnly => "READ_ONLY",
        ErrorCode::DiskFull => "DISK_FULL",
        ErrorCode::TargetExists => "TARGET_EXISTS",
        ErrorCode::NotFound => "NOT_FOUND",
        ErrorCode::DbError => "DB_ERROR",
        ErrorCode::IndexNotReady => "INDEX_NOT_READY",
        ErrorCode::XlsxValidationFailed => "XLSX_VALIDATION_FAILED",
        ErrorCode::XlsxFeatureRisk => "XLSX_FEATURE_RISK",
        ErrorCode::PdfSigned => "PDF_SIGNED",
        ErrorCode::PdfAnnotationValidationFailed => "PDF_ANNOTATION_VALIDATION_FAILED",
        ErrorCode::DocxReadOnlyNode => "DOCX_READ_ONLY_NODE",
        ErrorCode::DocxValidationFailed => "DOCX_VALIDATION_FAILED",
        ErrorCode::DocxFeatureRisk => "DOCX_FEATURE_RISK",
        ErrorCode::CsvValidationFailed => "CSV_VALIDATION_FAILED",
        ErrorCode::TagExists => "TAG_EXISTS",
        ErrorCode::EditLeaseConflict => "EDIT_LEASE_CONFLICT",
        ErrorCode::EpubResourceDenied => "EPUB_RESOURCE_DENIED",
        ErrorCode::ImageTooLarge => "IMAGE_TOO_LARGE",
    }
}

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .map_err(|e| format!("无法创建 tokio runtime：{e}"))
}

fn make_report_shell(input: &SampleInput, size_bytes: u64) -> SampleReport {
    SampleReport {
        sample_id: input.sample_id.clone(),
        category: input.category.clone(),
        engine: "hayro-lopdf".into(),
        file: input.file.display().to_string(),
        size_bytes,
        status: "error".into(),
        error_code: None,
        error_reason: None,
        error_message: None,
        expected_error: input.label.as_ref().and_then(|l| l.expected_error.clone()),
        expected_error_matched: None,
        handled_as_expected: false,
        panic_count: 0,
        page_count: 0,
        per_page_render_ms: Vec::new(),
        first_screen_ms: None,
        cache_hit_turn_p95_ms: None,
        peak_memory_bytes: None,
        memory_growth_ratio_200_turns: None,
        text_accuracy: None,
        reading_order_accuracy: None,
        unmapped_glyph_ratio: None,
        outline_title_accuracy: None,
        outline_levels_correct: None,
        outline_jump_page_accuracy: None,
        scheme_a_total_ms: None,
        scheme_b_total_ms: None,
        hayro_session_rebuilds: 0,
        elapsed_ms: 0.0,
        verdicts: MetricVerdicts::all_not_measured(),
        notes: Vec::new(),
    }
}

fn fill_error(report: &mut SampleReport, err: &AppError) {
    let payload = err.to_payload();
    report.error_code = Some(error_code_str(payload.code).to_string());
    report.error_message = Some(payload.message);
    if let Some(details) = &payload.details {
        report.error_reason = details
            .get("reason")
            .and_then(|v| v.as_str())
            .map(str::to_string);
    }
}

fn finalize_error_handling(report: &mut SampleReport) {
    let expected = report.expected_error.clone();
    let actual = report.error_code.clone();
    match expected {
        Some(exp) => {
            let matched = actual.as_deref() == Some(exp.as_str());
            report.expected_error_matched = Some(matched);
            report.handled_as_expected = matched && report.panic_count == 0;
            report.status = if matched { "expectedError" } else { "error" }.into();
        }
        None => {
            let handled = if report.category == "S4" {
                actual.as_deref() == Some("FILE_TOO_LARGE")
            } else if report.category == "S7" {
                actual.is_some()
            } else {
                false
            };
            report.handled_as_expected = handled && report.panic_count == 0;
            if handled {
                report.status = "expectedError".into();
            }
        }
    }
}

struct TurnStats {
    first_screen_ms: Option<f64>,
    cache_turn_p95_ms: Option<f64>,
    turn_durations_ms: Vec<f64>,
}

fn compute_sample_verdicts(report: &SampleReport, s7_ok: Option<bool>) -> MetricVerdicts {
    let mut v = MetricVerdicts::all_not_measured();
    if report.panic_count > 0 {
        v.panic_leak = Verdict::Fallback;
    } else {
        v.panic_leak = Verdict::Pass;
    }
    if report.category == "S7" {
        v.malformed_handling = malformed_verdict(s7_ok);
    } else if report.category == "S4" && report.handled_as_expected {
        v.malformed_handling = Verdict::Pass;
    }
    if report.status == "ok" {
        if let Some(first) = report.first_screen_ms {
            v.first_screen = first_screen_verdict(first, first, first);
        }
        if let Some(p95) = report.cache_hit_turn_p95_ms {
            v.cache_hit_turn = cache_hit_turn_verdict(p95);
        }
        if let Some(peak) = report.peak_memory_bytes {
            let growth_ok = report
                .memory_growth_ratio_200_turns
                .map(|r| r <= 0.25)
                .unwrap_or(true);
            v.peak_memory = peak_memory_verdict(peak, report.size_bytes, growth_ok);
        }
        if let Some(growth) = report.memory_growth_ratio_200_turns {
            v.memory_growth_200_turns = memory_growth_verdict(growth);
        }
        if let Some(acc) = report.text_accuracy {
            v.text_accuracy = text_accuracy_verdict(acc);
        }
        if let Some(acc) = report.reading_order_accuracy {
            v.reading_order_accuracy = reading_order_verdict(acc);
        }
        if let Some(ratio) = report.unmapped_glyph_ratio {
            v.unmapped_glyph_ratio = unmapped_ratio_verdict(ratio);
        }
        if let Some(title) = report.outline_title_accuracy {
            let levels = report.outline_levels_correct.unwrap_or(false);
            v.outline_title_accuracy = outline_title_verdict(title, levels);
        }
        if let Some(page) = report.outline_jump_page_accuracy {
            v.outline_jump_page_accuracy = outline_page_verdict(page);
        }
    }
    v.main_thread_block = Verdict::NotMeasured;
    v
}

fn run_sample(
    input: &SampleInput,
    options: &BenchOptions,
    report_sink: &mut SampleReport,
    turns_sink: &mut TurnStats,
) {
    let started = Instant::now();
    let size_bytes = std::fs::metadata(&input.file)
        .map(|m| m.len())
        .unwrap_or(0);
    report_sink.size_bytes = size_bytes;

    // 与快照池一致：超过文件大小上限的文件先看 metadata 直接拒绝，不读入内存。
    if size_bytes > options.limits.max_file_bytes {
        let err = AppError::file_too_large(size_bytes, options.limits.max_file_bytes);
        fill_error(report_sink, &err);
        finalize_error_handling(report_sink);
        report_sink.elapsed_ms = ms_between(started);
        // 未读入文件内容即被拒绝，不记录渲染峰值内存。
        return;
    }

    let bytes = match std::fs::read(&input.file) {
        Ok(b) => Arc::new(b),
        Err(e) => {
            let err = AppError::io(format!("读取样本失败：{e}"));
            fill_error(report_sink, &err);
            finalize_error_handling(report_sink);
            report_sink.elapsed_ms = ms_between(started);
            return;
        }
    };
    report_sink.size_bytes = bytes.len() as u64;

    let limits = options.limits.clone();
    let engine: Arc<dyn PdfEngine + Send + Sync> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    // 方案 A 对照：直接对文档调用 render（每次新建 RenderCache）。
    let doc = match engine.open_shared(bytes.clone(), None) {
        Ok(doc) => doc,
        Err(err) => {
            fill_error(report_sink, &err);
            finalize_error_handling(report_sink);
            report_sink.elapsed_ms = ms_between(started);
            if let Some((_, peak)) = process_memory_bytes() {
                report_sink.peak_memory_bytes = Some(peak);
            }
            return;
        }
    };
    let info = doc.info().clone();
    report_sink.page_count = info.page_count;
    if let Some(expected) = report_sink.expected_error.clone() {
        // 标注了期望错误但实际打开成功：不匹配（权限受限 PDF 应可阅读时不写 expectedError 或写 "OK"）。
        if expected != "OK" {
            report_sink.expected_error_matched = Some(false);
            report_sink.handled_as_expected = false;
            report_sink.status = "error".into();
            report_sink
                .notes
                .push("标注了 expectedError 但文档实际打开成功".into());
            report_sink.elapsed_ms = ms_between(started);
            if let Some((_, peak)) = process_memory_bytes() {
                report_sink.peak_memory_bytes = Some(peak);
            }
            return;
        }
    }

    let rt = match runtime() {
        Ok(rt) => rt,
        Err(e) => {
            report_sink.error_message = Some(e);
            report_sink.elapsed_ms = ms_between(started);
            return;
        }
    };
    let budget = RenderBudget::from_limits(&limits);
    let pool = RenderPool::new(engine.clone(), limits.clone());
    let tab_id = format!("bench-{}", input.sample_id);
    let page_count = info.page_count;

    // 逐页渲染（方案 B：渲染池会话复用 + 位图 LRU）与方案 A 对照。
    let mut per_page = Vec::with_capacity(page_count as usize);
    let mut scheme_a_total = 0.0f64;
    let mut scheme_b_total = 0.0f64;
    let mut first_error: Option<AppError> = None;
    for page in 0..page_count {
        let req = RenderRequest {
            doc_id: DocId(1),
            rev: Rev(1),
            page,
            scale: 1.0,
            rotation: Rotation::R0,
            clip_rect: None,
            format: BitmapFormat::Rgba,
            generation: 1,
        };
        // 方案 A：每次新建 RenderCache。
        let t_a = Instant::now();
        match doc.render(&req, &budget) {
            Ok(_) => {}
            Err(err) => {
                if first_error.is_none() {
                    first_error = Some(err);
                }
            }
        }
        scheme_a_total += ms_between(t_a);

        // 方案 B：RenderPool。
        let ctx = RenderJobContext {
            tab_id: tab_id.clone(),
            generation: 1,
            bytes: bytes.clone(),
            pages: Arc::new(info.pages.clone()),
            tile_key: None,
        };
        let t_b = Instant::now();
        let result = rt.block_on(pool.render(ctx, req, Priority::Visible));
        let elapsed_ms = ms_between(t_b);
        scheme_b_total += elapsed_ms;
        match result {
            Ok(_) => per_page.push(elapsed_ms),
            Err(err) => {
                if first_error.is_none() {
                    first_error = Some(err);
                }
                per_page.push(elapsed_ms);
                break;
            }
        }
    }
    report_sink.per_page_render_ms = per_page.clone();
    report_sink.first_screen_ms = per_page.first().copied();
    report_sink.scheme_a_total_ms = Some(scheme_a_total);
    report_sink.scheme_b_total_ms = Some(scheme_b_total);

    if let Some(err) = first_error {
        fill_error(report_sink, &err);
        finalize_error_handling(report_sink);
        report_sink.hayro_session_rebuilds = pool.stats().hayro_session_rebuilds;
        report_sink.elapsed_ms = ms_between(started);
        if let Some((_, peak)) = process_memory_bytes() {
            report_sink.peak_memory_bytes = Some(peak);
        }
        return;
    }

    // 连续翻页 200 次（循环访问各页，绝大多数命中位图缓存）与内存增长。
    let mut turn_durations = Vec::new();
    if options.run_200_turns && page_count > 0 {
        let before = process_memory_bytes().map(|(rss, _)| rss);
        for i in 0..200u32 {
            let page = i % page_count;
            let req = RenderRequest {
                doc_id: DocId(1),
                rev: Rev(1),
                page,
                scale: 1.0,
                rotation: Rotation::R0,
                clip_rect: None,
                format: BitmapFormat::Rgba,
                generation: 1,
            };
            let ctx = RenderJobContext {
                tab_id: tab_id.clone(),
                generation: 1,
                bytes: bytes.clone(),
                pages: Arc::new(info.pages.clone()),
                tile_key: None,
            };
            let t = Instant::now();
            match rt.block_on(pool.render(ctx, req, Priority::Visible)) {
                Ok(_) => turn_durations.push(ms_between(t)),
                Err(err) => {
                    report_sink
                        .notes
                        .push(format!("连续翻页第 {i} 次失败：{}", error_code_str(err.code())));
                    break;
                }
            }
        }
        let after = process_memory_bytes().map(|(rss, _)| rss);
        if let (Some(before), Some(after)) = (before, after) {
            if before > 0 {
                let ratio = ((after as f64 - before as f64) / before as f64).max(0.0);
                report_sink.memory_growth_ratio_200_turns = Some(ratio);
            }
        }
        report_sink.cache_hit_turn_p95_ms = percentile(&turn_durations, 95.0);
    }

    // 文本层与大纲（与渲染池共享同一份解析结果）。
    let mut layers = Vec::with_capacity(page_count as usize);
    let mut actual_pages = Vec::with_capacity(page_count as usize);
    for page in 0..page_count {
        match doc.page_text(page) {
            Ok(layer) => {
                actual_pages.push(layer.plain_text.clone());
                layers.push(layer);
            }
            Err(err) => {
                report_sink.notes.push(format!(
                    "第 {page} 页文字提取失败：{}",
                    error_code_str(err.code())
                ));
                actual_pages.push(String::new());
            }
        }
    }
    report_sink.unmapped_glyph_ratio = unmapped_glyph_ratio(&layers);
    if !layers.is_empty() && layers.iter().all(|l| l.source == TextSource::LopdfFallback) {
        report_sink
            .notes
            .push("全部页面文字层来自 lopdf 兜底（HayroGlyphs 为空或无法映射比例过高）".into());
    }

    if let Some(label) = &input.label {
        if !label.expected_text.is_empty() {
            let page_total = label.expected_text.len().max(actual_pages.len()).max(1);
            let mut sum = 0.0f64;
            for (i, expected) in label.expected_text.iter().enumerate() {
                let actual = actual_pages.get(i).map(String::as_str).unwrap_or("");
                sum += text_accuracy(expected, actual);
            }
            report_sink.text_accuracy = Some(sum / page_total as f64);
        }
        if !label.expected_reading_order.is_empty() {
            report_sink.reading_order_accuracy =
                reading_order_accuracy(&label.expected_reading_order, &actual_pages);
        }
        if !label.expected_outline.is_empty() {
            match doc.outline() {
                Ok(outline) => {
                    report_sink.outline_title_accuracy =
                        outline_title_accuracy(&label.expected_outline, &outline.items);
                    report_sink.outline_levels_correct =
                        outline_levels_correct(&label.expected_outline, &outline.items);
                    report_sink.outline_jump_page_accuracy =
                        outline_page_accuracy(&label.expected_outline, &outline.items);
                    for warning in &outline.warnings {
                        report_sink.notes.push(format!("大纲警告：{warning}"));
                    }
                }
                Err(err) => {
                    report_sink.notes.push(format!(
                        "大纲提取失败：{}",
                        error_code_str(err.code())
                    ));
                }
            }
        }
    } else {
        report_sink.notes.push("缺少标注文件：文本 / 阅读顺序 / 大纲准确率未测".into());
    }

    report_sink.hayro_session_rebuilds = pool.stats().hayro_session_rebuilds;
    if let Some((_, peak)) = process_memory_bytes() {
        report_sink.peak_memory_bytes = Some(peak);
    }
    report_sink.status = "ok".into();
    report_sink.handled_as_expected = true;
    report_sink.expected_error_matched = report_sink
        .expected_error
        .as_deref()
        .map(|exp| exp == "OK");
    report_sink.elapsed_ms = ms_between(started);

    let first = per_page.first().copied();
    turns_sink.first_screen_ms = first;
    turns_sink.cache_turn_p95_ms = report_sink.cache_hit_turn_p95_ms;
    turns_sink.turn_durations_ms = turn_durations;

    // 所有标准数据在 pool 释放前先取走；显式 drop 让 worker 线程尽快退出。
    pool.shutdown();
}

/// 运行压测：扫描样本目录，逐个隔离执行（catch_unwind），输出完整报告。
pub fn run_bench(options: &BenchOptions) -> Result<BenchReport, String> {
    let inputs = discover_inputs(options)?;
    let mut samples: Vec<SampleReport> = Vec::new();
    let mut all_turns: Vec<f64> = Vec::new();
    let mut first_screens_all: Vec<f64> = Vec::new();
    let mut notes: Vec<String> = Vec::new();

    for input in &inputs {
        let size_bytes = std::fs::metadata(&input.file).map(|m| m.len()).unwrap_or(0);
        let mut report = make_report_shell(input, size_bytes);
        let mut turns = TurnStats {
            first_screen_ms: None,
            cache_turn_p95_ms: None,
            turn_durations_ms: Vec::new(),
        };
        // 每个样本外层再包一层 catch_unwind：单个样本 panic 不中断整轮。
        let isolated = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_sample(input, options, &mut report, &mut turns);
        }));
        if isolated.is_err() {
            report.panic_count += 1;
            report.status = "panic".into();
            report.handled_as_expected = false;
            report.error_code = Some("PARSE_FAILED".into());
            report.error_message = Some("压测运行器捕获到样本 panic".into());
            report.notes.push("catch_unwind 捕获到未处理的 panic".into());
        }
        if report.status == "ok" {
            if let Some(first) = report.first_screen_ms {
                first_screens_all.push(first);
            }
            all_turns.extend(turns.turn_durations_ms.iter().copied());
            let _ = turns.cache_turn_p95_ms;
        }
        samples.push(report);
    }

    // S7 处理情况（供每样本与总体判定复用）。
    let s7_samples: Vec<&SampleReport> = samples.iter().filter(|s| s.category == "S7").collect();
    let s7_ok: Option<bool> = if s7_samples.is_empty() {
        None
    } else {
        Some(s7_samples.iter().all(|s| match s.expected_error.as_deref() {
            Some(_) => s.handled_as_expected && s.panic_count == 0,
            None => {
                s.panic_count == 0
                    && (s.status == "ok" || s.error_code.is_some())}
        }))
    };
    for sample in &mut samples {
        let sample_s7_ok = if sample.category == "S7" {
            Some(match sample.expected_error.as_deref() {
                Some(_) => sample.handled_as_expected && sample.panic_count == 0,
                None => sample.panic_count == 0 && (sample.status == "ok" || sample.error_code.is_some()),
            })
        } else {
            None
        };
        sample.verdicts = compute_sample_verdicts(sample, sample_s7_ok);
    }

    // 汇总指标。
    let ok_samples: Vec<&SampleReport> = samples.iter().filter(|s| s.status == "ok").collect();
    let expected_error_sample_count = samples
        .iter()
        .filter(|s| s.status == "expectedError")
        .count();
    let first_p50 = percentile(&first_screens_all, 50.0);
    let first_p95 = percentile(&first_screens_all, 95.0);
    let first_max = first_screens_all
        .iter()
        .copied()
        .fold(None::<f64>, |acc, v| Some(acc.map_or(v, |a| a.max(v))));
    let turn_p95 = percentile(&all_turns, 95.0);

    let min_opt = |vals: Vec<f64>| -> Option<f64> {
        vals.into_iter().fold(None::<f64>, |acc, v| Some(acc.map_or(v, |a| a.min(v))))
    };
    let text = min_opt(
        ok_samples
            .iter()
            .filter_map(|s| s.text_accuracy)
            .collect(),
    );
    let reading = min_opt(
        ok_samples
            .iter()
            .filter_map(|s| s.reading_order_accuracy)
            .collect(),
    );
    // 无法映射字形比例取最差（最大）值。
    let unmapped = ok_samples
        .iter()
        .filter_map(|s| s.unmapped_glyph_ratio)
        .fold(None::<f64>, |acc, v| Some(acc.map_or(v, |a| a.max(v))));
    let outline_title = min_opt(
        ok_samples
            .iter()
            .filter_map(|s| s.outline_title_accuracy)
            .collect(),
    );
    let outline_levels: Option<bool> = {
        let levels: Vec<bool> = ok_samples
            .iter()
            .filter_map(|s| s.outline_levels_correct)
            .collect();
        if levels.is_empty() {
            None
        } else {
            Some(levels.iter().all(|b| *b))
        }
    };
    let outline_page = min_opt(
        ok_samples
            .iter()
            .filter_map(|s| s.outline_jump_page_accuracy)
            .collect(),
    );
    let growth = ok_samples
        .iter()
        .filter_map(|s| s.memory_growth_ratio_200_turns)
        .fold(None::<f64>, |acc, v| Some(acc.map_or(v, |a| a.max(v))));
    let max_peak = samples
        .iter()
        .filter_map(|s| s.peak_memory_bytes)
        .max();
    let scheme_a_total = if ok_samples.is_empty() {
        None
    } else {
        Some(ok_samples.iter().filter_map(|s| s.scheme_a_total_ms).sum())
    };
    let scheme_b_total = if ok_samples.is_empty() {
        None
    } else {
        Some(ok_samples.iter().filter_map(|s| s.scheme_b_total_ms).sum())
    };
    let session_rebuilds: u64 = samples.iter().map(|s| s.hayro_session_rebuilds).sum();
    let panic_count: u32 = samples.iter().map(|s| s.panic_count).sum();

    // S4 峰值内存判定：对每个 S4 样本分别按「snapshot×2 + 1GiB」判定，取最差档位。
    let s4_samples: Vec<&SampleReport> = samples
        .iter()
        .filter(|s| s.category == "S4" && s.peak_memory_bytes.is_some())
        .collect();
    let peak_verdict = if s4_samples.is_empty() {
        Verdict::NotMeasured
    } else {
        let mut worst = Verdict::Pass;
        for s in &s4_samples {
            let growth_ok = s
                .memory_growth_ratio_200_turns
                .map(|r| r <= 0.25)
                .unwrap_or(true);
            let v = peak_memory_verdict(
                s.peak_memory_bytes.unwrap_or(0),
                s.size_bytes,
                growth_ok,
            );
            if matches!(v, Verdict::Fallback)
                || (matches!(v, Verdict::Watch) && worst == Verdict::Pass)
            {
                worst = v;
            }
        }
        worst
    };

    let mut verdicts = MetricVerdicts::all_not_measured();
    verdicts.panic_leak = panic_verdict(panic_count);
    verdicts.malformed_handling = malformed_verdict(s7_ok);
    verdicts.main_thread_block = Verdict::NotMeasured;
    if let (Some(p50), Some(p95), Some(mx)) = (first_p50, first_p95, first_max) {
        verdicts.first_screen = first_screen_verdict(p50, p95, mx);
    } else {
        verdicts.first_screen = Verdict::NotMeasured;
    }
    verdicts.cache_hit_turn = turn_p95
        .map(cache_hit_turn_verdict)
        .unwrap_or(Verdict::NotMeasured);
    verdicts.peak_memory = peak_verdict;
    verdicts.memory_growth_200_turns = growth
        .map(memory_growth_verdict)
        .unwrap_or(Verdict::NotMeasured);
    verdicts.text_accuracy = text.map(text_accuracy_verdict).unwrap_or(Verdict::NotMeasured);
    verdicts.reading_order_accuracy = reading
        .map(reading_order_verdict)
        .unwrap_or(Verdict::NotMeasured);
    verdicts.unmapped_glyph_ratio = unmapped
        .map(unmapped_ratio_verdict)
        .unwrap_or(Verdict::NotMeasured);
    verdicts.outline_title_accuracy = match (outline_title, outline_levels) {
        (Some(t), Some(l)) => outline_title_verdict(t, l),
        (Some(t), None) => outline_title_verdict(t, false),
        _ => Verdict::NotMeasured,
    };
    verdicts.outline_jump_page_accuracy = outline_page
        .map(outline_page_verdict)
        .unwrap_or(Verdict::NotMeasured);

    // S5 频繁 RENDER_TIMEOUT：S5 样本中出现 RENDER_TIMEOUT 即视为需要评估。
    let s5_timeouts = samples
        .iter()
        .filter(|s| s.category == "S5" && s.error_code.as_deref() == Some("RENDER_TIMEOUT"))
        .count();
    let s5_frequent_timeout = s5_timeouts > 0;
    let conclusion = overall_conclusion(&verdicts, s5_frequent_timeout);

    let mut reasons = Vec::new();
    let mut push_reason = |text: String| reasons.push(text);
    match verdicts.panic_leak {
        Verdict::Fallback => push_reason(format!("检测到 {panic_count} 次 panic 泄漏")),
        _ => {}
    }
    if verdicts.malformed_handling == Verdict::Fallback {
        push_reason("S7 畸形 / 加密 / 截断样本存在未按预期返回错误码或超时的情况".into());
    }
    match verdicts.first_screen {
        Verdict::Fallback => push_reason("首屏渲染耗时落入 Fallback（p95 > 1500ms 或首屏 > 3000ms）".into()),
        Verdict::Watch => push_reason("首屏渲染耗时处于 Watch，可继续优化（如减少首屏渲染开销）".into()),
        _ => {}
    }
    match verdicts.cache_hit_turn {
        Verdict::Fallback => push_reason("缓存命中翻页 p95 > 150ms".into()),
        Verdict::Watch => push_reason("缓存命中翻页 p95 处于 50–150ms".into()),
        _ => {}
    }
    if verdicts.text_accuracy == Verdict::Fallback {
        push_reason("lopdf 文本兜底后中文文本准确率仍 < 95%".into());
    } else if verdicts.text_accuracy == Verdict::Watch {
        push_reason("中文文本准确率 95–98%，保留 hayro 渲染 + lopdf 文本兜底".into());
    }
    if verdicts.unmapped_glyph_ratio == Verdict::Fallback {
        push_reason("无法映射字形比例 > 5%".into());
    } else if verdicts.unmapped_glyph_ratio == Verdict::Watch {
        push_reason("无法映射字形比例 1–5%".into());
    }
    if verdicts.outline_title_accuracy != Verdict::Pass
        && verdicts.outline_title_accuracy != Verdict::NotMeasured
    {
        push_reason("大纲标题 / 层级未达 Pass，建议改进 get_toc 后处理".into());
    }
    if verdicts.outline_jump_page_accuracy != Verdict::Pass
        && verdicts.outline_jump_page_accuracy != Verdict::NotMeasured
    {
        push_reason("大纲跳转页码正确率未达 Pass".into());
    }
    if s5_frequent_timeout {
        push_reason(format!("S5 超高分辨率 / 复杂矢量样本出现 {s5_timeouts} 次 RENDER_TIMEOUT"));
    }
    if growth.map(memory_growth_verdict) == Some(Verdict::Fallback) {
        push_reason("连续翻页 200 次后内存增长 > 25%".into());
    }
    drop(push_reason);
    if reasons.is_empty() {
        reasons.push("所有已测指标均为 Pass（或 notMeasured），未触发兜底与 PDFium 评估条件".into());
    }
    if s4_samples.is_empty() {
        notes.push("缺少 S4 大文件样本的峰值内存实测，峰值内存判定为 notMeasured".into());
    }
    notes.push("主线程阻塞在纯后端压测中无法测量，固定标记为 notMeasured（不填 0）".into());
    let default_limits = QuireLimits::default();
    if options.limits.max_file_bytes != default_limits.max_file_bytes {
        notes.push(format!(
            "本次运行覆盖了 max_file_bytes：{} 字节（默认 {} 字节）",
            options.limits.max_file_bytes, default_limits.max_file_bytes
        ));
    }
    if !options.run_200_turns {
        notes.push("本次运行关闭了连续翻页 200 次内存测试".into());
    }

    // 类别覆盖。
    let covered: BTreeSet<String> = samples.iter().map(|s| s.category.clone()).collect();
    let covered_categories: Vec<String> = ALL_CATEGORIES
        .iter()
        .filter(|c| covered.contains(**c))
        .map(|c| c.to_string())
        .collect();
    let missing_categories: Vec<String> = ALL_CATEGORIES
        .iter()
        .filter(|c| !covered.contains(**c))
        .map(|c| c.to_string())
        .collect();
    if !missing_categories.is_empty() {
        notes.push(format!(
            "缺少以下样本类别（未纳入统计）：{}",
            missing_categories.join(", ")
        ));
    }

    let environment = EnvironmentInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        cpu: cpu_info(),
        total_memory_bytes: sysmem::total_physical_memory(),
        process_rss_bytes: process_memory_bytes().map(|(rss, _)| rss),
    };

    let summary = Summary {
        sample_count: samples.len(),
        ok_sample_count: ok_samples.len(),
        expected_error_sample_count,
        first_screen_p50_ms: first_p50,
        first_screen_p95_ms: first_p95,
        first_screen_max_ms: first_max,
        cache_hit_turn_p95_ms: turn_p95,
        memory_peak_bytes: max_peak,
        memory_growth_ratio_200_turns: growth,
        text_accuracy: text,
        reading_order_accuracy: reading,
        unmapped_glyph_ratio: unmapped,
        outline_title_accuracy: outline_title,
        outline_levels_correct: outline_levels,
        outline_jump_page_accuracy: outline_page,
        scheme_a_total_ms: scheme_a_total,
        scheme_b_total_ms: scheme_b_total,
        hayro_session_rebuilds: session_rebuilds,
        panic_count,
        main_thread_block: "notMeasured".into(),
        verdicts,
    };

    Ok(BenchReport {
        schema_version: 1,
        generated_at_unix_secs: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        engine: "hayro-lopdf".into(),
        build_mode: if cfg!(debug_assertions) { "debug" } else { "release" }.into(),
        environment,
        samples_dir: options.samples_dir.display().to_string(),
        labels_dir: options.labels_dir.as_ref().map(|p| p.display().to_string()),
        main_thread_block: "notMeasured".into(),
        samples,
        covered_categories,
        missing_categories,
        summary,
        overall: Overall {
            conclusion,
            reasons,
        },
        notes,
    })
}

/// 把报告渲染成 Markdown 汇总。
pub fn render_markdown(report: &BenchReport) -> String {
    let mut out = String::new();
    out.push_str("# Quire 纯 Rust PDF 压测报告\n\n");
    out.push_str(&format!(
        "- 引擎：`{}`；构建模式：`{}`；样本数：{}（成功 {}，预期错误 {}）\n",
        report.engine,
        report.build_mode,
        report.summary.sample_count,
        report.summary.ok_sample_count,
        report.summary.expected_error_sample_count
    ));
    out.push_str(&format!(
        "- 环境：{} / {} / {}；系统内存：{}；进程 RSS：{}\n",
        report.environment.os,
        report.environment.arch,
        report.environment.cpu,
        report
            .environment
            .total_memory_bytes
            .map(|b| format!("{:.1} GiB", b as f64 / 1024.0 / 1024.0 / 1024.0))
            .unwrap_or_else(|| "unknown".into()),
        report
            .environment
            .process_rss_bytes
            .map(|b| format!("{:.1} MiB", b as f64 / 1024.0 / 1024.0))
            .unwrap_or_else(|| "unknown".into())
    ));
    out.push_str(&format!(
        "- 类别覆盖：{}；缺失：{}\n",
        if report.covered_categories.is_empty() {
            "无".to_string()
        } else {
            report.covered_categories.join(", ")
        },
        if report.missing_categories.is_empty() {
            "无".to_string()
        } else {
            report.missing_categories.join(", ")
        }
    ));
    out.push_str(&format!(
        "- 总体结论：**{}**\n\n",
        report.overall.conclusion.as_str()
    ));

    out.push_str("## 指标判定\n\n| 指标 | 数值 | 判定 |\n|---|---|---|\n");
    let v = &report.summary.verdicts;
    let rows: Vec<(&str, String, Verdict)> = vec![
        (
            "首屏渲染耗时 p50 / p95 / max (ms)",
            format_opt3(
                report.summary.first_screen_p50_ms,
                report.summary.first_screen_p95_ms,
                report.summary.first_screen_max_ms,
            ),
            v.first_screen,
        ),
        (
            "缓存命中翻页 p95 (ms)",
            format_opt(report.summary.cache_hit_turn_p95_ms, |x| format!("{x:.2}")),
            v.cache_hit_turn,
        ),
        (
            "峰值内存 (MiB)",
            report
                .summary
                .memory_peak_bytes
                .map(|b| format!("{:.1}", b as f64 / 1024.0 / 1024.0))
                .unwrap_or_else(|| "notMeasured".into()),
            v.peak_memory,
        ),
        (
            "连续翻页 200 次内存增长",
            report
                .summary
                .memory_growth_ratio_200_turns
                .map(|r| format!("{:.1}%", r * 100.0))
                .unwrap_or_else(|| "notMeasured".into()),
            v.memory_growth_200_turns,
        ),
        (
            "文本字符准确率",
            format_opt_pct(report.summary.text_accuracy),
            v.text_accuracy,
        ),
        (
            "阅读顺序正确率",
            format_opt_pct(report.summary.reading_order_accuracy),
            v.reading_order_accuracy,
        ),
        (
            "无法映射字形比例",
            format_opt_pct(report.summary.unmapped_glyph_ratio),
            v.unmapped_glyph_ratio,
        ),
        (
            "大纲标题正确率（层级正确）",
            format!(
                "{} ({})",
                format_opt_pct(report.summary.outline_title_accuracy),
                report
                    .summary
                    .outline_levels_correct
                    .map(|b| if b { "是" } else { "否" })
                    .unwrap_or("未测")
            ),
            v.outline_title_accuracy,
        ),
        (
            "大纲跳转页码正确率",
            format_opt_pct(report.summary.outline_jump_page_accuracy),
            v.outline_jump_page_accuracy,
        ),
        (
            "panic 泄漏次数",
            report.summary.panic_count.to_string(),
            v.panic_leak,
        ),
        (
            "畸形文件处理（S7）",
            match v.malformed_handling {
                Verdict::Pass => "全部返回明确错误码".into(),
                Verdict::Fallback => "存在未按预期处理".into(),
                _ => "未测".into(),
            },
            v.malformed_handling,
        ),
        (
            "主线程阻塞",
            "notMeasured（纯后端无法测量）".into(),
            v.main_thread_block,
        ),
        (
            "Hayro 会话重建次数",
            report.summary.hayro_session_rebuilds.to_string(),
            Verdict::NotMeasured,
        ),
        (
            "方案 A 总耗时 (ms)",
            format_opt(report.summary.scheme_a_total_ms, |x| format!("{x:.2}")),
            Verdict::NotMeasured,
        ),
        (
            "方案 B 总耗时 (ms)",
            format_opt(report.summary.scheme_b_total_ms, |x| format!("{x:.2}")),
            Verdict::NotMeasured,
        ),
    ];
    for (name, value, verdict) in rows {
        out.push_str(&format!("| {name} | {value} | {} |\n", verdict.as_str()));
    }

    out.push_str("\n## 结论理由\n\n");
    for reason in &report.overall.reasons {
        out.push_str(&format!("- {reason}\n"));
    }

    out.push_str("\n## 样本明细\n\n| 样本 | 类别 | 状态 | 错误码 | 页数 | 首屏 ms | 文本准确率 | 大纲标题/页码 | 方案 A/B ms |\n|---|---|---|---|---|---|---|---|---|\n");
    for s in &report.samples {
        out.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} / {} | {} / {} |\n",
            s.sample_id,
            s.category,
            s.status,
            s.error_code.as_deref().unwrap_or("-"),
            s.page_count,
            format_opt(s.first_screen_ms, |x| format!("{x:.2}")),
            format_opt_pct(s.text_accuracy),
            format_opt_pct(s.outline_title_accuracy),
            format_opt_pct(s.outline_jump_page_accuracy),
            format_opt(s.scheme_a_total_ms, |x| format!("{x:.2}")),
            format_opt(s.scheme_b_total_ms, |x| format!("{x:.2}")),
        ));
    }

    if !report.notes.is_empty() {
        out.push_str("\n## 备注\n\n");
        for note in &report.notes {
            out.push_str(&format!("- {note}\n"));
        }
    }
    out
}

fn format_opt(value: Option<f64>, f: impl FnOnce(f64) -> String) -> String {
    value.map(f).unwrap_or_else(|| "notMeasured".into())
}

fn format_opt3(a: Option<f64>, b: Option<f64>, c: Option<f64>) -> String {
    format!(
        "{} / {} / {}",
        format_opt(a, |x| format!("{x:.2}")),
        format_opt(b, |x| format!("{x:.2}")),
        format_opt(c, |x| format!("{x:.2}"))
    )
}

fn format_opt_pct(value: Option<f64>) -> String {
    value
        .map(|v| format!("{:.2}%", v * 100.0))
        .unwrap_or_else(|| "notMeasured".into())
}

/// 引擎标识字符串（与报告字段保持一致）。
pub fn engine_id_string(id: EngineId) -> String {
    serde_json::to_value(id)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "hayro-lopdf".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accuracy_normalizes_nfkc_and_whitespace() {
        assert_eq!(text_accuracy("中文测试", "中文测试"), 1.0);
        // 全角字母 / 数字经 NFKC 与半角一致
        assert_eq!(text_accuracy("ＡＢＣ１２３", "ABC123"), 1.0);
        // 空白差异不影响
        assert_eq!(text_accuracy("hello world\n", " hello\tworld "), 1.0);
    }

    #[test]
    fn accuracy_known_edit_distance() {
        // 标注长度 4，替换 1 个字符 → 1 - 1/4 = 0.75
        assert!((text_accuracy("abcd", "abxd") - 0.75).abs() < 1e-9);
        // 标注长度 4，删除 1 个字符 → 0.75
        assert!((text_accuracy("abcd", "abc") - 0.75).abs() < 1e-9);
        // 完全不同 → 0
        assert_eq!(text_accuracy("ab", "xy"), 0.0);
    }

    #[test]
    fn accuracy_empty_label_does_not_panic() {
        assert_eq!(text_accuracy("", ""), 1.0);
        assert_eq!(text_accuracy("", "extra"), 0.0);
        assert_eq!(text_accuracy("   ", "\n\t"), 1.0);
    }

    #[test]
    fn edit_distance_examples() {
        assert_eq!(char_edit_distance("kitten", "sitting"), 3);
        assert_eq!(char_edit_distance("", "abc"), 3);
        assert_eq!(char_edit_distance("abc", ""), 3);
        assert_eq!(char_edit_distance("中文", "中文字"), 1);
    }

    #[test]
    fn reading_order_respects_paragraph_sequence() {
        let expected = vec![vec!["第一段".to_string(), "第二段".to_string()]];
        assert_eq!(
            reading_order_accuracy(&expected, &["第一段\n第二段".to_string()]),
            Some(1.0)
        );
        // 顺序颠倒：第二段先出现，按顺序查找只能命中一个
        assert_eq!(
            reading_order_accuracy(&expected, &["第二段\n第一段".to_string()]),
            Some(0.5)
        );
        assert_eq!(reading_order_accuracy(&[], &[]), None);
    }

    #[test]
    fn outline_helpers_detect_level_mismatch_and_page_errors() {
        let actual = vec![OutlineItem {
            title: "Chapter 1".into(),
            page: Some(0),
            children: vec![OutlineItem {
                title: "Section 1.1".into(),
                page: Some(1),
                children: vec![],
            }],
        }];
        let good = vec![
            ExpectedOutline {
                title: "Chapter 1".into(),
                level: 1,
                page: Some(0),
            },
            ExpectedOutline {
                title: "Section 1.1".into(),
                level: 2,
                page: Some(1),
            },
        ];
        assert_eq!(outline_levels_correct(&good, &actual), Some(true));
        assert_eq!(outline_page_accuracy(&good, &actual), Some(1.0));
        assert_eq!(outline_title_accuracy(&good, &actual), Some(1.0));

        // 层级错乱（期望两级平级）必须被识别
        let flat_expected = vec![
            ExpectedOutline {
                title: "Chapter 1".into(),
                level: 1,
                page: Some(0),
            },
            ExpectedOutline {
                title: "Section 1.1".into(),
                level: 1,
                page: Some(1),
            },
        ];
        assert_eq!(outline_levels_correct(&flat_expected, &actual), Some(false));
        assert_eq!(
            outline_title_verdict(1.0, false),
            Verdict::Fallback,
            "层级错乱应为 Fallback"
        );

        // 页码错一项：1/2
        let wrong_page = vec![
            ExpectedOutline {
                title: "Chapter 1".into(),
                level: 1,
                page: Some(1),
            },
            ExpectedOutline {
                title: "Section 1.1".into(),
                level: 2,
                page: Some(1),
            },
        ];
        assert_eq!(outline_page_accuracy(&wrong_page, &actual), Some(0.5));
    }

    #[test]
    fn verdict_boundaries_are_exact() {
        // 首屏：p50=300,p95=800 Pass；超过一点 Watch；p95>1500 或 max>3000 Fallback
        assert_eq!(first_screen_verdict(300.0, 800.0, 1000.0), Verdict::Pass);
        assert_eq!(first_screen_verdict(300.1, 800.0, 1000.0), Verdict::Watch);
        assert_eq!(first_screen_verdict(100.0, 800.1, 1000.0), Verdict::Watch);
        assert_eq!(first_screen_verdict(100.0, 1500.0, 1000.0), Verdict::Watch);
        assert_eq!(first_screen_verdict(100.0, 1500.1, 1000.0), Verdict::Fallback);
        assert_eq!(first_screen_verdict(100.0, 500.0, 3000.1), Verdict::Fallback);

        // 缓存命中翻页
        assert_eq!(cache_hit_turn_verdict(50.0), Verdict::Pass);
        assert_eq!(cache_hit_turn_verdict(50.1), Verdict::Watch);
        assert_eq!(cache_hit_turn_verdict(150.0), Verdict::Watch);
        assert_eq!(cache_hit_turn_verdict(150.1), Verdict::Fallback);

        // 200 次翻页内存增长
        assert_eq!(memory_growth_verdict(0.10), Verdict::Pass);
        assert_eq!(memory_growth_verdict(0.1001), Verdict::Watch);
        assert_eq!(memory_growth_verdict(0.25), Verdict::Watch);
        assert_eq!(memory_growth_verdict(0.2501), Verdict::Fallback);

        // 峰值内存：snapshot×2 + 1GiB
        let snap = 100 * 1024 * 1024u64; // 100 MiB
        let bound = 2 * snap + 1024 * 1024 * 1024;
        assert_eq!(peak_memory_verdict(bound, snap, true), Verdict::Pass);
        assert_eq!(peak_memory_verdict(bound + 1, snap, true), Verdict::Watch);
        assert_eq!(peak_memory_verdict(bound + 1, snap, false), Verdict::Fallback);

        // 文本准确率
        assert_eq!(text_accuracy_verdict(0.98), Verdict::Pass);
        assert_eq!(text_accuracy_verdict(0.9799), Verdict::Watch);
        assert_eq!(text_accuracy_verdict(0.95), Verdict::Watch);
        assert_eq!(text_accuracy_verdict(0.9499), Verdict::Fallback);

        // 阅读顺序
        assert_eq!(reading_order_verdict(0.95), Verdict::Pass);
        assert_eq!(reading_order_verdict(0.9499), Verdict::Watch);
        assert_eq!(reading_order_verdict(0.90), Verdict::Watch);
        assert_eq!(reading_order_verdict(0.8999), Verdict::Fallback);

        // 无法映射字形比例
        assert_eq!(unmapped_ratio_verdict(0.01), Verdict::Pass);
        assert_eq!(unmapped_ratio_verdict(0.0101), Verdict::Watch);
        assert_eq!(unmapped_ratio_verdict(0.05), Verdict::Watch);
        assert_eq!(unmapped_ratio_verdict(0.0501), Verdict::Fallback);

        // 大纲标题 / 层级
        assert_eq!(outline_title_verdict(0.98, true), Verdict::Pass);
        assert_eq!(outline_title_verdict(0.9799, true), Verdict::Watch);
        assert_eq!(outline_title_verdict(0.95, true), Verdict::Watch);
        assert_eq!(outline_title_verdict(0.9499, true), Verdict::Fallback);
        assert_eq!(outline_title_verdict(1.0, false), Verdict::Fallback);

        // 大纲跳转页码
        assert_eq!(outline_page_verdict(0.99), Verdict::Pass);
        assert_eq!(outline_page_verdict(0.9899), Verdict::Watch);
        assert_eq!(outline_page_verdict(0.97), Verdict::Watch);
        assert_eq!(outline_page_verdict(0.9699), Verdict::Fallback);

        // panic / 畸形文件
        assert_eq!(panic_verdict(0), Verdict::Pass);
        assert_eq!(panic_verdict(1), Verdict::Fallback);
        assert_eq!(malformed_verdict(Some(true)), Verdict::Pass);
        assert_eq!(malformed_verdict(Some(false)), Verdict::Fallback);
        assert_eq!(malformed_verdict(None), Verdict::NotMeasured);
    }

    #[test]
    fn overall_conclusion_rules() {
        let mut v = MetricVerdicts::all_not_measured();
        v.first_screen = Verdict::Pass;
        v.cache_hit_turn = Verdict::Pass;
        v.peak_memory = Verdict::Pass;
        v.memory_growth_200_turns = Verdict::Pass;
        v.text_accuracy = Verdict::Pass;
        v.reading_order_accuracy = Verdict::Pass;
        v.unmapped_glyph_ratio = Verdict::Pass;
        v.outline_title_accuracy = Verdict::Pass;
        v.outline_jump_page_accuracy = Verdict::Pass;
        v.panic_leak = Verdict::Pass;
        v.malformed_handling = Verdict::Pass;
        assert_eq!(overall_conclusion(&v, false), Conclusion::Go);
        // 性能仅 Watch → 仍可 Go
        let mut watch_perf = v;
        watch_perf.first_screen = Verdict::Watch;
        assert_eq!(overall_conclusion(&watch_perf, false), Conclusion::Go);
        // 文本 95–98% → 局部兜底
        let mut watch_text = v;
        watch_text.text_accuracy = Verdict::Watch;
        assert_eq!(overall_conclusion(&watch_text, false), Conclusion::LocalFallback);
        // 大纲未达 Pass → 局部兜底
        let mut outline_watch = v;
        outline_watch.outline_title_accuracy = Verdict::Watch;
        assert_eq!(overall_conclusion(&outline_watch, false), Conclusion::LocalFallback);
        // 文本 < 95% → 建议评估 PDFium
        let mut bad_text = v;
        bad_text.text_accuracy = Verdict::Fallback;
        assert_eq!(overall_conclusion(&bad_text, false), Conclusion::EvaluatePdfium);
        // 首屏 Fallback → 建议评估 PDFium
        let mut bad_first = v;
        bad_first.first_screen = Verdict::Fallback;
        assert_eq!(overall_conclusion(&bad_first, false), Conclusion::EvaluatePdfium);
        // panic → 建议评估 PDFium
        let mut bad_panic = v;
        bad_panic.panic_leak = Verdict::Fallback;
        assert_eq!(overall_conclusion(&bad_panic, false), Conclusion::EvaluatePdfium);
        // S5 频繁超时 → 建议评估 PDFium
        assert_eq!(overall_conclusion(&v, true), Conclusion::EvaluatePdfium);
    }

    #[test]
    fn percentile_uses_nearest_rank() {
        assert_eq!(percentile(&[], 95.0), None);
        let values: Vec<f64> = (1..=100).map(|x| x as f64).collect();
        assert_eq!(percentile(&values, 50.0), Some(50.0));
        assert_eq!(percentile(&values, 95.0), Some(95.0));
        assert_eq!(percentile(&[42.0], 95.0), Some(42.0));
    }

    #[test]
    fn unmapped_ratio_uses_char_weight_and_page_fallback() {
        let plain = |text: &str, flag: bool| quire_pdf::engine::PageTextLayer {
            page: 0,
            spans: vec![],
            plain_text: text.into(),
            source: TextSource::HayroGlyphs,
            had_unmapped_glyphs: flag,
        };
        // 两页共 10 个字符，其中被标记页 2 个字符 → 2/10
        let ratio = unmapped_glyph_ratio(&[plain("abcdefgh", false), plain("ij", true)]).unwrap();
        assert!((ratio - 0.2).abs() < 1e-9);
        // 纯扫描（无文字）：被标记页 1/2
        let ratio = unmapped_glyph_ratio(&[plain("", false), plain("", true)]).unwrap();
        assert!((ratio - 0.5).abs() < 1e-9);
        assert_eq!(unmapped_glyph_ratio(&[]), None);
    }

    #[test]
    fn label_file_parses_camel_case_example() {
        let raw = r#"{
            "sampleId": "S1-001",
            "category": "S1",
            "expectedText": ["第一页", "第二页"],
            "expectedReadingOrder": [["段落一", "段落二"], ["段落一"]],
            "expectedOutline": [{"title": "第一章", "level": 1, "page": 0}],
            "expectedError": null
        }"#;
        let label: LabelFile = serde_json::from_str(raw).unwrap();
        assert_eq!(label.sample_id.as_deref(), Some("S1-001"));
        assert_eq!(label.category.as_deref(), Some("S1"));
        assert_eq!(label.expected_text, vec!["第一页", "第二页"]);
        assert_eq!(label.expected_reading_order.len(), 2);
        assert_eq!(label.expected_outline[0].title, "第一章");
        assert_eq!(label.expected_outline[0].page, Some(0));
        assert!(label.expected_error.is_none());
    }
}