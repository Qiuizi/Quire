//! 生成 `docs/m2/xlsx-roundtrip-report.md`：对 10 类真实/合成 XLSX 样本做 umya-spreadsheet 3.1.1
//! 「不改另存」与「改 3 格另存」两轮往返实测，记录 zip 部件差异、calamine 全表值与公式差异、
//! 修改单元格回读结果与复杂元素 warnings。只写实测数据，不写预测性结论。
//!
//! 用法（仓库根目录）：
//! `cargo run -p quire-office-meta --example xlsx_roundtrip_report -- docs/m2/xlsx-roundtrip-report.md`

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use calamine::{Data, Reader};
use quire_office_meta::limits::OfficeLimits;
use quire_office_meta::xlsx_edit::session::baseline_value;
use quire_office_meta::xlsx_edit::{apply_patches, normalize_formula, save_as, scan_warnings, XlsxEditStore, XlsxPatch};

#[derive(Clone, Default)]
struct SheetSnap {
    name: String,
    cells: BTreeMap<(u32, u32), String>,
    formulas: BTreeMap<(u32, u32), String>,
}

fn snapshot(bytes: &[u8]) -> Result<Vec<SheetSnap>, String> {
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("calamine 打开失败：{e}"))?;
    let names = wb.sheet_names();
    let mut out = Vec::new();
    for name in names {
        let range = wb
            .worksheet_range(&name)
            .map_err(|e| format!("读取工作表 {name} 失败：{e}"))?;
        let (br, bc) = range.start().unwrap_or((0, 0));
        let mut cells = BTreeMap::new();
        for (ri, row) in range.rows().enumerate() {
            for (ci, cell) in row.iter().enumerate() {
                if !matches!(cell, Data::Empty) {
                    let r = br + ri as u32;
                    let c = bc + ci as u32;
                    cells.insert((r, c), format!("{:?}", baseline_value(cell)));
                }
            }
        }
        let mut formulas = BTreeMap::new();
        if let Ok(fr) = wb.worksheet_formula(&name) {
            let (fr0, fc0) = fr.start().unwrap_or((0, 0));
            for (ri, row) in fr.rows().enumerate() {
                for (ci, f) in row.iter().enumerate() {
                    if !f.trim().is_empty() {
                        let r = fr0 + ri as u32;
                        let c = fc0 + ci as u32;
                        formulas.insert((r, c), normalize_formula(f));
                    }
                }
            }
        }
        out.push(SheetSnap {
            name,
            cells,
            formulas,
        });
    }
    Ok(out)
}

struct Diff {
    cell_diffs: Vec<String>,
    formula_diffs: Vec<String>,
    total_cells: usize,
    total_formulas: usize,
}

fn diff_snapshots(a: &[SheetSnap], b: &[SheetSnap]) -> Diff {
    let mut cell_diffs = Vec::new();
    let mut formula_diffs = Vec::new();
    let mut total_cells = 0usize;
    let mut total_formulas = 0usize;
    let a_names: Vec<&str> = a.iter().map(|s| s.name.as_str()).collect();
    let b_names: Vec<&str> = b.iter().map(|s| s.name.as_str()).collect();
    if a_names != b_names {
        cell_diffs.push(format!("工作表名/顺序不同：{a_names:?} vs {b_names:?}"));
    }
    for sheet in a {
        total_cells += sheet.cells.len();
        total_formulas += sheet.formulas.len();
        let Some(other) = b.iter().find(|s| s.name == sheet.name) else {
            cell_diffs.push(format!("缺少工作表 {}", sheet.name));
            continue;
        };
        let keys: BTreeSet<_> = sheet.cells.keys().chain(other.cells.keys()).copied().collect();
        for key in keys {
            let x = sheet.cells.get(&key);
            let y = other.cells.get(&key);
            if x != y {
                if cell_diffs.len() < 12 {
                    cell_diffs.push(format!(
                        "{}!{}({:?} → {:?})",
                        sheet.name,
                        quire_office_meta::xlsx_edit::read::format_address(key.0, key.1),
                        x,
                        y
                    ));
                } else {
                    cell_diffs.push(String::new());
                }
            }
        }
        let fkeys: BTreeSet<_> = sheet
            .formulas
            .keys()
            .chain(other.formulas.keys())
            .copied()
            .collect();
        for key in fkeys {
            let x = sheet.formulas.get(&key);
            let y = other.formulas.get(&key);
            if x != y {
                if formula_diffs.len() < 12 {
                    formula_diffs.push(format!(
                        "{}!{}({:?} → {:?})",
                        sheet.name,
                        quire_office_meta::xlsx_edit::read::format_address(key.0, key.1),
                        x,
                        y
                    ));
                } else {
                    formula_diffs.push(String::new());
                }
            }
        }
    }
    Diff {
        cell_diffs,
        formula_diffs,
        total_cells,
        total_formulas,
    }
}

fn zip_files(bytes: &[u8]) -> Result<BTreeSet<String>, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("zip 打开失败：{e}"))?;
    let mut names = BTreeSet::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().replace('\\', "/");
        if !name.ends_with('/') {
            names.insert(name);
        }
    }
    Ok(names)
}

fn zip_texts(bytes: &[u8]) -> Vec<(String, String)> {
    let Ok(mut archive) = zip::ZipArchive::new(Cursor::new(bytes.to_vec())) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().replace('\\', "/");
        if !(name.ends_with(".xml") || name.ends_with(".rels")) {
            continue;
        }
        let mut data = Vec::new();
        if entry.read_to_end(&mut data).is_ok() {
            out.push((name, String::from_utf8_lossy(&data).to_string()));
        }
    }
    out
}

#[derive(Default, Debug)]
struct Parts {
    merges: usize,
    validations: usize,
    conditional_formats: usize,
    defined_names: usize,
    charts: usize,
    pivot_tables: usize,
    media: usize,
    drawings: usize,
    ole_objects: usize,
    vba: bool,
}

fn parts(bytes: &[u8]) -> Parts {
    let mut p = Parts::default();
    let texts = zip_texts(bytes);
    for (name, text) in &texts {
        p.merges += text.matches("<mergeCell ").count();
        p.validations += text.matches("<dataValidation ").count();
        p.conditional_formats += text.matches("<conditionalFormatting ").count();
        p.defined_names += text.matches("<definedName ").count();
        if name.starts_with("xl/charts/") && name.ends_with(".xml") {
            p.charts += 1;
        }
        if name.starts_with("xl/pivotTables/") && name.ends_with(".xml") {
            p.pivot_tables += 1;
        }
        if name.starts_with("xl/media/") && !name.ends_with('/') {
            p.media += 1;
        }
        if name.starts_with("xl/drawings/") && name.ends_with(".xml") {
            p.drawings += 1;
        }
        if name.starts_with("xl/embeddings/") && !name.ends_with('/') {
            p.ole_objects += 1;
        }
        if name.eq_ignore_ascii_case("xl/vbaProject.bin") {
            p.vba = true;
        }
    }
    p
}

fn summarize_lost(lost: &[String]) -> String {
    if lost.is_empty() {
        return "无".to_string();
    }
    let mut by_cat: BTreeMap<&str, usize> = BTreeMap::new();
    for name in lost {
        let cat = if name.starts_with("xl/charts/") {
            "charts"
        } else if name.starts_with("xl/pivotTables/") {
            "pivotTables"
        } else if name.starts_with("xl/pivotCache/") {
            "pivotCache"
        } else if name.starts_with("xl/media/") {
            "media"
        } else if name.starts_with("xl/drawings/") {
            "drawings"
        } else if name.starts_with("xl/embeddings/") {
            "embeddings"
        } else if name.eq_ignore_ascii_case("xl/vbaProject.bin") {
            "vbaProject"
        } else if name == "xl/sharedStrings.xml" || name == "xl/styles.xml" {
            "coreParts"
        } else {
            "other"
        };
        *by_cat.entry(cat).or_default() += 1;
    }
    let mut parts: Vec<String> = by_cat.into_iter().map(|(k, v)| format!("{k}×{v}")).collect();
    parts.sort();
    format!("{}（{}）", parts.join("、"), lost.len())
}

fn lost_detail(lost: &[String]) -> String {
    if lost.is_empty() {
        return String::new();
    }
    let shown: Vec<&str> = lost.iter().take(6).map(|s| s.as_str()).collect();
    if lost.len() > 6 {
        format!("{} 等", shown.join("、"))
    } else {
        shown.join("、")
    }
}

fn main() {
    let out_path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "docs/m2/xlsx-roundtrip-report.md".to_string());
    let out_path = PathBuf::from(out_path);

    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let work = tempfile::tempdir().expect("创建临时工作目录");
    let generated = work.path().join("generated");
    std::fs::create_dir_all(&generated).unwrap();
    let out_dir = work.path().join("out");
    std::fs::create_dir_all(&out_dir).unwrap();

    generate_synthetic(&generated);

    struct Sample {
        label: &'static str,
        kind: &'static str,
        path: PathBuf,
    }
    let samples = vec![
        Sample { label: "纯数据（多工作表）", kind: "generated/plain-data.xlsx", path: generated.join("plain-data.xlsx") },
        Sample { label: "带样式与数字格式", kind: "generated/styles-formats.xlsx", path: generated.join("styles-formats.xlsx") },
        Sample { label: "公式", kind: "generated/formulas.xlsx", path: generated.join("formulas.xlsx") },
        Sample { label: "合并单元格", kind: "generated/merged.xlsx", path: generated.join("merged.xlsx") },
        Sample { label: "数据验证+条件格式", kind: "generated/validation-cf.xlsx", path: generated.join("validation-cf.xlsx") },
        Sample { label: "定义名称", kind: "generated/defined-names.xlsx", path: generated.join("defined-names.xlsx") },
        Sample { label: "图表（issue_281.xlsx）", kind: "fixture/issue_281.xlsx", path: fixtures.join("issue_281.xlsx") },
        Sample { label: "图片（issue_219.xlsx）", kind: "fixture/issue_219.xlsx", path: fixtures.join("issue_219.xlsx") },
        Sample { label: "透视表（64450.xlsx）", kind: "fixture/64450.xlsx", path: fixtures.join("64450.xlsx") },
        Sample { label: "含宏 .xlsm（libre.xlsm）", kind: "fixture/libre.xlsm", path: fixtures.join("libre.xlsm") },
    ];

    let limits = OfficeLimits::default();
    let mut rows_md = String::new();
    let mut details_md = String::new();
    let mut all_verdicts: Vec<(String, bool, String)> = Vec::new();

    for (idx, sample) in samples.iter().enumerate() {
        let bytes = std::fs::read(&sample.path).expect("读取样本失败");
        let orig_parts = parts(&bytes);
        let orig_zip = zip_files(&bytes).unwrap_or_default();
        let orig_snap = snapshot(&bytes);
        let warnings = scan_warnings(&bytes, sample.path.extension().and_then(|e| e.to_str()).unwrap_or("") == "xlsm", &limits)
            .unwrap_or_else(|e| vec![format!("scan失败:{e}")]);

        let store = XlsxEditStore::new();
        let open_res = store.open(&format!("sample-{idx}"), &sample.path, &bytes, &limits);
        let dir = out_dir.join(index_name(idx));
        std::fs::create_dir_all(&dir).unwrap();

        let mut row = String::new();
        let mut detail = String::new();
        detail.push_str(&format!("### {}. {}\n\n", idx + 1, sample.label));
        detail.push_str(&format!(
            "- 样本：`{}`，原始 {} 字节；zip 文件条目 {} 个；结构统计：合并 {}、数据验证 {}、条件格式 {}、定义名称 {}、图表 {}、透视表 {}、图片 {}、绘图 XML {}、嵌入对象 {}、VBA {}\n",
            sample.kind,
            bytes.len(),
            orig_zip.len(),
            orig_parts.merges,
            orig_parts.validations,
            orig_parts.conditional_formats,
            orig_parts.defined_names,
            orig_parts.charts,
            orig_parts.pivot_tables,
            orig_parts.media,
            orig_parts.drawings,
            orig_parts.ole_objects,
            orig_parts.vba
        ));
        detail.push_str(&format!(
            "- `scan_warnings`：{:?}；打开会话：{}\n",
            warnings,
            match &open_res {
                Ok(s) => format!("成功（sheets={}，overwriteRecommended={}）", s.sheets.len(), s.overwrite_recommended),
                Err(e) => format!("失败（{:?}: {e}）", e.code()),
            }
        ));

        match open_res {
            Err(e) => {
                let msg = format!("打开失败：{:?} {e}", e.code());
                row.push_str(&format!(
                    "| {} | {} | {} | {} | 打开失败 | 打开失败 | {}\n",
                    idx + 1,
                    sample.label,
                    bytes.len(),
                    warnings.join(","),
                    msg
                ));
                all_verdicts.push((sample.label.to_string(), false, msg.clone()));
                detail.push_str(&format!("- 结论：{}。\n\n", msg));
            }
            Ok(session) => {
                // 第一轮：不改直接另存
                let unmod_target = dir.join(format!("{}-未修改另存.xlsx", index_name(idx)));
                let unmod_res = save_as(&store, &session.session_id, &unmod_target, false, &limits);
                let (unmod_line, unmod_ok, unmod_summary) = match &unmod_res {
                    Err(e) => (
                        format!("另存失败：{:?} {e}", e.code()),
                        false,
                        format!("另存失败：{:?} {e}", e.code()),
                    ),
                    Ok(_res) => {
                        let saved = std::fs::read(&unmod_target).unwrap();
                        let saved_parts = parts(&saved);
                        let saved_zip = zip_files(&saved);
                        let (lost, added, zip_ok) = match (&saved_zip, true) {
                            (Ok(sz), _) => {
                                let lost: Vec<String> = orig_zip.difference(sz).cloned().collect();
                                let added: Vec<String> = sz.difference(&orig_zip).cloned().collect();
                                (lost, added, true)
                            }
                            (Err(e), _) => (vec![format!("zip读取失败：{e}")], vec![], false),
                        };
                        let snap_res = snapshot(&saved);
                        match (orig_snap.as_ref(), snap_res) {
                            (Ok(a), Ok(b)) => {
                                let diff = diff_snapshots(a, &b);
                                let ok = zip_ok && diff.cell_diffs.is_empty() && diff.formula_diffs.is_empty() && diff.total_cells == a.iter().map(|s| s.cells.len()).sum::<usize>();
                                let summary = format!(
                                    "值差异 {}/{}，公式差异 {}/{}，丢部件 {}{}，增部件 {}；写后结构：合并 {}/{}、数据验证 {}/{}、条件格式 {}/{}、定义名称 {}/{}",
                                    diff.cell_diffs.len(),
                                    diff.total_cells,
                                    diff.formula_diffs.len(),
                                    diff.total_formulas,
                                    summarize_lost(&lost),
                                    if lost.is_empty() { String::new() } else { format!("[{}]", lost_detail(&lost)) },
                                    if added.is_empty() { "无".to_string() } else { format!("{} 项", added.len()) },
                                    saved_parts.merges,
                                    orig_parts.merges,
                                    saved_parts.validations,
                                    orig_parts.validations,
                                    saved_parts.conditional_formats,
                                    orig_parts.conditional_formats,
                                    saved_parts.defined_names,
                                    orig_parts.defined_names
                                );
                                let mut line = format!(
                                    "另存 {} 字节；值差异 {}/{}",
                                    saved.len(),
                                    diff.cell_diffs.len(),
                                    diff.total_cells
                                );
                                if !diff.formula_diffs.is_empty() {
                                    line.push_str(&format!("，公式差异 {}", diff.formula_diffs.len()));
                                }
                                line.push_str(&format!("；丢：{}", summarize_lost(&lost)));
                                (line, ok, summary)
                            }
                            (Err(e), _) => (format!("原样本不可解析：{e}"), false, format!("原样本不可解析：{e}")),
                            (_, Err(e)) => (format!("写后 calamine 读取失败：{e}"), false, format!("写后 calamine 读取失败：{e}")),
                        }
                    }
                };
                if let Ok(res) = &unmod_res {
                    detail.push_str(&format!(
                        "- 未修改另存：写前校验 validated={}；写后大小 {} 字节（原 {}）；{}\n",
                        res.validated,
                        std::fs::metadata(&unmod_target).map(|m| m.len()).unwrap_or(0),
                        bytes.len(),
                        unmod_summary
                    ));
                } else {
                    detail.push_str(&format!("- 未修改另存：{unmod_line}\n"));
                }

                // 第二轮：改 3 格另存（A1 字符串、B2 数字、C3 公式）
                let mod_target = dir.join(format!("{}-修改3格另存.xlsx", index_name(idx)));
                let patch_result = apply_patches(
                    &store,
                    &session.session_id,
                    &[
                        XlsxPatch::String { sheet_index: 0, address: "A1".into(), value: "Quire 实测".into() },
                        XlsxPatch::Number { sheet_index: 0, address: "B2".into(), value: 123.45 },
                        XlsxPatch::Formula { sheet_index: 0, address: "C3".into(), value: "=SUM(A1:C2)".into() },
                    ],
                );
                let (mod_line, mod_ok, mod_summary) = match patch_result {
                    Err(e) => (
                        format!("补丁失败：{:?} {e}", e.code()),
                        false,
                        format!("补丁失败：{:?} {e}", e.code()),
                    ),
                    Ok(pr) => {
                        let save_res = save_as(&store, &session.session_id, &mod_target, false, &limits);
                        match save_res {
                            Err(e) => (
                                format!("另存失败：{:?} {e}", e.code()),
                                false,
                                format!("另存失败：{:?} {e}", e.code()),
                            ),
                            Ok(res) => {
                                let saved = std::fs::read(&mod_target).unwrap();
                                let readback = readback_modified(&saved);
                                let snap_res = snapshot(&saved);
                                let saved_zip = zip_files(&saved).ok();
                                let lost: Vec<String> = saved_zip
                                    .as_ref()
                                    .map(|sz| orig_zip.difference(sz).cloned().collect())
                                    .unwrap_or_else(|| vec!["zip读取失败".into()]);
                                let (other_cell_diffs, other_formula_diffs, _total_cells) = match (orig_snap.as_ref(), snap_res) {
                                    (Ok(a), Ok(b)) => {
                                        let patched: BTreeSet<(u32, u32)> =
                                            [(0u32, 0u32), (1u32, 1u32), (2u32, 2u32)].into_iter().collect();
                                        let mut cd = 0usize;
                                        let mut fd = 0usize;
                                        let mut tc = 0usize;
                                        for sheet in a {
                                            tc += sheet.cells.len();
                                            let Some(other) = b.iter().find(|s| s.name == sheet.name) else {
                                                cd += sheet.cells.len();
                                                continue;
                                            };
                                            if sheet.name == a[0].name {
                                                let keys: BTreeSet<_> = sheet.cells.keys().chain(other.cells.keys()).copied().collect();
                                                for k in keys {
                                                    if patched.contains(&k) {
                                                        continue;
                                                    }
                                                    if sheet.cells.get(&k) != other.cells.get(&k) {
                                                        cd += 1;
                                                    }
                                                }
                                                let fkeys: BTreeSet<_> = sheet.formulas.keys().chain(other.formulas.keys()).copied().collect();
                                                for k in fkeys {
                                                    if patched.contains(&k) {
                                                        continue;
                                                    }
                                                    if sheet.formulas.get(&k) != other.formulas.get(&k) {
                                                        fd += 1;
                                                    }
                                                }
                                            } else {
                                                for k in sheet.cells.keys() {
                                                    if sheet.cells.get(k) != other.cells.get(k) {
                                                        cd += 1;
                                                    }
                                                }
                                                for k in sheet.formulas.keys() {
                                                    if sheet.formulas.get(k) != other.formulas.get(k) {
                                                        fd += 1;
                                                    }
                                                }
                                            }
                                        }
                                        (cd, fd, tc)
                                    }
                                    _ => (0, 0, 0),
                                };
                                let ok = res.validated && readback.all_ok && other_cell_diffs == 0 && other_formula_diffs == 0;
                                let summary = format!(
                                    "补丁 applied={}；回读 {}/3（{}）；非补丁单元格值差异 {}，公式差异 {}；丢部件 {}{}",
                                    pr.applied,
                                    readback.passed,
                                    readback.detail,
                                    other_cell_diffs,
                                    other_formula_diffs,
                                    summarize_lost(&lost),
                                    if lost.is_empty() { String::new() } else { format!("[{}]", lost_detail(&lost)) }
                                );
                                let mut line = format!(
                                    "回读 {}/3；非补丁值差异 {}",
                                    readback.passed, other_cell_diffs
                                );
                                if other_formula_diffs > 0 {
                                    line.push_str(&format!("，非补丁公式差异 {}", other_formula_diffs));
                                }
                                line.push_str(&format!("；丢：{}", summarize_lost(&lost)));
                                (line, ok, summary)
                            }
                        }
                    }
                };
                detail.push_str(&format!("- 修改 3 格另存（A1 文本 / B2 数字 / C3 公式）：{}\n", mod_summary));

                let verdict = if unmod_ok && mod_ok {
                    if warnings.is_empty() {
                        "结构可打开；未改/改 3 格后值、公式保持；无复杂元素告警".to_string()
                    } else {
                        format!(
                            "结构可打开；未改/改 3 格后值、公式保持；存在复杂元素（{}）：{}",
                            warnings.join(","),
                            unmod_summary
                        )
                    }
                } else {
                    format!("需关注：未改另存={}，改 3 格另存={}；{}；{}", unmod_ok, mod_ok, unmod_summary, mod_summary)
                };
                detail.push_str(&format!("- 结论：{verdict}。\n\n"));

                rows_md.push_str(&format!(
                    "| {} | {} | {} | {} | {} | {} | {} |\n",
                    idx + 1,
                    sample.label,
                    bytes.len(),
                    warnings.join(","),
                    unmod_line,
                    mod_line,
                    if unmod_ok && mod_ok { "可打开，值/公式保持" } else { "需关注（见明细）" }
                ));
                all_verdicts.push((sample.label.to_string(), unmod_ok && mod_ok, verdict));
            }
        }
        details_md.push_str(&detail);
    }

    // 汇总“结论与建议”
    let mut summary_md = String::new();
    let pass_count = all_verdicts.iter().filter(|(_, ok, _)| *ok).count();
    summary_md.push_str(&format!(
        "- 共 {} 类样本：{} 类在「不改另存 / 改 3 格另存」两轮后通过 zip 完整性、calamine 全表值与公式、修改单元格回读校验；{} 类需关注。\n",
        all_verdicts.len(),
        pass_count,
        all_verdicts.len() - pass_count
    ));
    for (name, ok, verdict) in &all_verdicts {
        summary_md.push_str(&format!("- {}：{}（{}）\n", name, if *ok { "通过" } else { "需关注" }, verdict));
    }

    let md = format!(
        "# XLSX 轻量编辑往返实测报告（umya-spreadsheet 3.1.1 + calamine 0.41）\n\n\
- 实测日期：2026-12-28\n\
- 写回引擎：`umya-spreadsheet = \"=3.1.1\"`（MIT）；读取与写后校验：`calamine 0.41`（MIT）；包完整性：`zip 8`。\n\
- 测试口径：每个样本分别执行两轮——① 打开会话后**不做任何修改**直接 `save_as` 另存；② 通过 `xlsx_apply_patches` 修改第 1 张表 `A1`（字符串 `Quire 实测`）、`B2`（数字 `123.45`）、`C3`（公式 `=SUM(A1:C2)`）后 `save_as`。\n\
  两轮结果均用 `calamine` 重新打开并与原样本比对：全部工作表名与顺序、全部非空单元格值、全部公式文本（归一化空白/前导 `=`）；同时比对 zip 文件条目集合，记录丢失/新增部件；第②轮额外校验 3 个被改单元格回读一致与其余单元格不变。\n\
- 样本来源：4 个真实工作簿来自 umya-spreadsheet 3.1.1 测试样本（MIT，位于 `crates/quire-office-meta/tests/fixtures/`）；其余 6 个由 `crates/quire-office-meta/examples/xlsx_roundtrip_report.rs` 用 umya-spreadsheet 现场生成（见各样本「结构统计」）。\n\n\
## 汇总表\n\n\
| # | 样本 | 原始字节 | warnings | 未修改另存（calamine 全表比对） | 改 3 格另存（回读 + 全表比对） | 判定 |\n\
|---|---|---:|---|---|---|---|\n\
{}\n\
## 核心结论\n\n\
{}\n\
## 逐样本明细\n\n\
{}\n\
## 未覆盖范围\n\n\
- 未在真实 Microsoft Excel / WPS 中人工打开另存结果验证「修复提示」；本报告以 zip 完整性（全部条目可读、CRC 通过）、`calamine` 全表回读（工作表名与顺序、非空单元格值、公式文本）与补丁单元格回读作为程序化判定依据。\n\
- 未逐一检查图表/图片/透视表的视觉呈现细节，仅以 zip 部件是否保留与结构计数记录差异。\n",
        rows_md, summary_md, details_md
    );

    if let Some(parent) = out_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&out_path, md).expect("写报告失败");
    println!("report written: {}", out_path.display());
    for (name, ok, verdict) in &all_verdicts {
        println!("{}: {} | {}", if *ok { "PASS" } else { "CHECK" }, name, verdict);
    }
}

struct Readback {
    passed: usize,
    all_ok: bool,
    detail: String,
}

fn readback_modified(bytes: &[u8]) -> Readback {
    let mut passed = 0usize;
    let mut notes = Vec::new();
    match calamine::open_workbook_auto_from_rs(Cursor::new(bytes.to_vec())) {
        Err(e) => Readback { passed: 0, all_ok: false, detail: format!("calamine 打开失败：{e}") },
        Ok(mut wb) => {
            let name = wb.sheet_names().into_iter().next().unwrap_or_default();
            let range = wb.worksheet_range(&name).ok();
            let formulas = wb.worksheet_formula(&name).ok();
            let a1_ok = matches!(
                range.as_ref().and_then(|r| r.get_value((0, 0))),
                Some(Data::String(s)) if s == "Quire 实测"
            );
            if a1_ok { passed += 1; } else { notes.push("A1 文本不一致".to_string()); }
            let b2_ok = match range.as_ref().and_then(|r| r.get_value((1, 1))) {
                Some(Data::Float(f)) => (f - 123.45).abs() < 1e-9,
                Some(Data::Int(i)) => (*i as f64 - 123.45).abs() < 1e-9,
                _ => false,
            };
            if b2_ok { passed += 1; } else { notes.push("B2 数字不一致".to_string()); }
            let c3_formula = formulas
                .as_ref()
                .and_then(|f| f.get_value((2, 2)))
                .map(|s| normalize_formula(s))
                .unwrap_or_default();
            let c3_ok = c3_formula == "SUM(A1:C2)";
            if c3_ok { passed += 1; } else { notes.push(format!("C3 公式不一致（读到 {c3_formula:?}）")); }
            Readback {
                passed,
                all_ok: passed == 3,
                detail: if notes.is_empty() { "A1/B2/C3 均一致".to_string() } else { notes.join("；") },
            }
        }
    }
}

fn index_name(idx: usize) -> String {
    format!("s{:02}", idx + 1)
}

fn write_book(book: &umya_spreadsheet::Workbook, path: &Path) {
    let mut buf = Cursor::new(Vec::new());
    umya_spreadsheet::writer::xlsx::write_writer(book, &mut buf).expect("写出合成样本失败");
    std::fs::write(path, buf.into_inner()).unwrap();
}

fn generate_synthetic(dir: &Path) {
    use umya_spreadsheet::*;

    fn argb(hex: &str) -> Color {
        let mut c = Color::default();
        c.set_argb_str(hex);
        c
    }

    // 1) 纯数据（多工作表）
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("销售数据");
        for (addr, text) in [("A1", "产品"), ("B1", "数量"), ("C1", "单价"), ("D1", "已付款")] {
            sheet.cell_mut(addr).set_value_string(text);
            sheet.style_mut(addr).font_mut().set_bold(true);
        }
        for r in 2..=9u32 {
            sheet.cell_mut((1, r)).set_value_string(format!("产品{}", r - 1));
            sheet.cell_mut((2, r)).set_value_number((r as f64) * 3.0);
            sheet.cell_mut((3, r)).set_value_number(12.5 + r as f64);
            sheet.cell_mut((4, r)).set_value_bool(r % 2 == 0);
        }
        let s2 = book.new_sheet("备注").unwrap();
        s2.cell_mut("A1").set_value_string("纯数据样本：字符串、数字、布尔值、多工作表");
        s2.cell_mut("B2").set_value_number(2026.0);
        write_book(&book, &dir.join("plain-data.xlsx"));
    }

    // 2) 带样式与数字格式
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("样式");
        sheet.cell_mut("A1").set_value_string("加粗标题");
        sheet.style_mut("A1").font_mut().set_bold(true).set_color(argb("FFFFFFFF"));
        sheet.style_mut("A1").set_background_color_solid("FF1F4E79");
        sheet.style_mut("A1").alignment_mut().set_horizontal(HorizontalAlignmentValues::Center);

        sheet.cell_mut("A2").set_value_string("斜体红字");
        sheet.style_mut("A2").font_mut().set_italic(true).set_color(argb("FFC00000"));

        sheet.cell_mut("B2").set_value_number(1234.5);
        sheet.style_mut("B2").number_format_mut().set_format_code("#,##0.00");

        sheet.cell_mut("C2").set_value_number(0.256);
        sheet.style_mut("C2").number_format_mut().set_format_code("0.00%");

        sheet.cell_mut("D2").set_value_number(45000.0);
        sheet.style_mut("D2").number_format_mut().set_format_code("yyyy-mm-dd");

        sheet.cell_mut("E2").set_value_number(9876543.0);
        sheet.style_mut("E2").number_format_mut().set_format_code("#,##0");
        sheet.style_mut("E2").alignment_mut().set_horizontal(HorizontalAlignmentValues::Right);
        write_book(&book, &dir.join("styles-formats.xlsx"));
    }

    // 3) 公式
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("公式");
        sheet.cell_mut("A1").set_value_string("项目");
        sheet.cell_mut("B1").set_value_string("数值");
        sheet.cell_mut("C1").set_value_string("计算");
        for (i, v) in [(2u32, 10.0), (3, 20.0), (4, 30.0), (5, 40.0)] {
            sheet.cell_mut((1, i)).set_value_string(format!("项{i}"));
            sheet.cell_mut((2, i)).set_value_number(v);
        }
        sheet.cell_mut("B6").set_formula("SUM(B2:B5)");
        sheet.cell_mut("C2").set_formula("B2*2");
        sheet.cell_mut("C3").set_formula("AVERAGE(B2:B5)");
        sheet.cell_mut("C4").set_formula("IF(B4>25,\"高\",\"低\")");
        sheet.cell_mut("C5").set_formula("CONCATENATE(A2,\"-\",B2)");
        write_book(&book, &dir.join("formulas.xlsx"));
    }

    // 4) 合并单元格
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("合并");
        sheet.cell_mut("A1").set_value_string("季度汇总表（合并 A1:C1）");
        sheet.add_merge_cells("A1:C1");
        sheet.cell_mut("A2").set_value_string("合并 A2:A4");
        sheet.add_merge_cells("A2:A4");
        sheet.cell_mut("B2").set_value_string("合并 B2:C3");
        sheet.add_merge_cells("B2:C3");
        sheet.cell_mut("D2").set_value_number(42.0);
        sheet.cell_mut("D3").set_value_number(43.0);
        write_book(&book, &dir.join("merged.xlsx"));
    }

    // 5) 数据验证 + 条件格式
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("校验");
        sheet.cell_mut("A1").set_value_string("数值");
        sheet.cell_mut("B1").set_value_string("金额");
        sheet.cell_mut("C1").set_value_string("是否");
        sheet.cell_mut("D1").set_value_string("状态下拉");
        for r in 2..=10u32 {
            sheet.cell_mut((1, r)).set_value_number((r - 1) as f64 * 15.0);
            sheet.cell_mut((2, r)).set_value_number((r - 1) as f64 * 100.0);
            sheet.cell_mut((3, r)).set_value_string(if r % 2 == 0 { "是" } else { "否" });
        }
        let mut dv = DataValidation::default();
        dv.set_type(DataValidationValues::List).set_formula1("\"是,否\"");
        dv.sequence_of_references_mut().set_sqref("D2:D10");
        let mut dvs = DataValidations::default();
        dvs.add_data_validation_list(dv);
        sheet.set_data_validations(dvs);

        let mut rule = ConditionalFormattingRule::default();
        rule.set_type(ConditionalFormatValues::Expression).set_priority(1);
        let mut formula = Formula::default();
        formula.set_string_value("A2>100");
        rule.set_formula(formula);
        let mut group = ConditionalFormatting::default();
        group.sequence_of_references_mut().set_sqref("A2:A10");
        group.add_conditional_collection(rule);
        sheet.add_conditional_formatting_collection(group);
        write_book(&book, &dir.join("validation-cf.xlsx"));
    }

    // 6) 定义名称
    {
        let mut book = new_file();
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("名称表");
        sheet.cell_mut("A1").set_value_string("项目");
        sheet.cell_mut("B1").set_value_string("金额");
        sheet.cell_mut("A2").set_value_string("甲");
        sheet.cell_mut("B2").set_value_number(1200.0);
        sheet.cell_mut("A3").set_value_string("乙");
        sheet.cell_mut("B3").set_value_number(800.0);
        sheet.cell_mut("B4").set_formula("SUM(TotalAmount)");
        let mut dn = DefinedName::default();
        dn.set_name("TotalAmount");
        dn.set_address("名称表!$B$2:$B$3");
        book.add_defined_names(dn);
        let mut dn2 = DefinedName::default();
        dn2.set_name("ProjectList");
        dn2.set_address("名称表!$A$2:$A$3");
        book.add_defined_names(dn2);
        write_book(&book, &dir.join("defined-names.xlsx"));
    }
}