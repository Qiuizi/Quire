//! M1-T5 烟测：用代码生成小型 PDF（含截断 / 随机字节 / 加密 / 超限文件），
//! 跑通 `pdf_bench` 的完整流程，验证报告字段、错误码与判定结果。

#[path = "bench_support/mod.rs"]
mod bench_support;

use std::fs;
use std::path::{Path, PathBuf};

use bench_support::{
    render_markdown, run_bench, BenchOptions, BenchReport, Conclusion, Verdict,
};
use quire_core::QuireLimits;
use serde_json::Value;

// ---------- 测试用 PDF 构造（与 tests/m1_engine.rs 同源的最小 PDF） ----------

fn assemble(version: &str, objects: &[String]) -> Vec<u8> {
    let mut pdf = format!("%PDF-{version}\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, body));
    }
    let xref_at = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
    pdf.push_str("0000000000 65535 f \n");
    for off in &offsets {
        pdf.push_str(&format!("{off:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        objects.len() + 1,
        xref_at
    ));
    pdf.into_bytes()
}

fn stream_obj(content: &str) -> String {
    format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content)
}

/// 3 页文字 PDF（合成样本，非真实中文样本）：每页两行，标题在前、正文在后。
fn text_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 7 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            stream_obj("BT /F1 14 Tf 20 85 Td (First Page Title) Tj ET\nBT /F1 12 Tf 20 40 Td (First Page Body) Tj ET"),
            stream_obj("BT /F1 14 Tf 20 85 Td (Second Page Title) Tj ET\nBT /F1 12 Tf 20 40 Td (Second Page Body) Tj ET"),
            stream_obj("BT /F1 14 Tf 20 85 Td (Third Page Title) Tj ET\nBT /F1 12 Tf 20 40 Td (Third Page Body) Tj ET"),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ],
    )
}

/// 两页 + 两级书签（Chapter 1 > Section 1.1，Chapter 2）。
fn outline_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R /PageMode /UseOutlines >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 5 0 R >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 6 0 R >>".into(),
            stream_obj(" "),
            stream_obj(" "),
            "<< /Type /Outlines /First 8 0 R /Last 10 0 R /Count 3 >>".into(),
            "<< /Title (Chapter 1) /Parent 7 0 R /Next 10 0 R /First 9 0 R /Last 9 0 R /Count 1 /Dest [3 0 R /Fit] >>".into(),
            "<< /Title (Section 1.1) /Parent 8 0 R /Dest [4 0 R /Fit] >>".into(),
            "<< /Title (Chapter 2) /Parent 7 0 R /Dest [4 0 R /Fit] >>".into(),
        ],
    )
}

/// 用 lopdf 把 text_pdf 加密成需要密码的 PDF。
fn encrypted_pdf() -> Vec<u8> {
    let mut doc = lopdf::Document::load_mem(&text_pdf()).expect("加载测试 PDF");
    doc.trailer.set(
        "ID",
        lopdf::Object::Array(vec![
            lopdf::Object::string_literal(vec![1u8; 16]),
            lopdf::Object::string_literal(vec![2u8; 16]),
        ]),
    );
    let version = lopdf::EncryptionVersion::V2 {
        document: &doc,
        owner_password: "owner-secret",
        user_password: "user-secret",
        key_length: 128,
        permissions: lopdf::Permissions::all(),
    };
    let state = lopdf::EncryptionState::try_from(version).expect("构造加密状态");
    doc.encrypt(&state).expect("加密 PDF");
    let mut out = Vec::new();
    doc.save_to(&mut out).expect("保存加密 PDF");
    out
}

fn write_label(dir: &Path, stem: &str, label: Value) {
    let path = dir.join(format!("{stem}.json"));
    fs::write(&path, serde_json::to_vec_pretty(&label).unwrap()).expect("写入标注");
}

fn write_sample(dir: &Path, name: &str, bytes: &[u8]) {
    fs::write(dir.join(name), bytes).expect("写入样本");
}

fn make_temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "quire-pdf-bench-{tag}-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

/// 生成完整烟测样本集：S1 文字、S2 无标注、S3 大纲、S4 超限、S7 加密/截断/随机字节。
fn prepare_fixtures(root: &Path) -> (PathBuf, PathBuf) {
    let samples = root.join("samples");
    let labels = root.join("labels");
    fs::create_dir_all(&samples).unwrap();
    fs::create_dir_all(&labels).unwrap();

    // S1：3 页文字（合成英文，不含中文，仅用于跑通管线）。
    write_sample(&samples, "S1-synthetic-text.pdf", &text_pdf());
    write_label(
        &labels,
        "S1-synthetic-text",
        serde_json::json!({
            "sampleId": "S1-synthetic-text",
            "category": "S1",
            "expectedText": [
                "First Page Title First Page Body",
                "Second Page Title Second Page Body",
                "Third Page Title Third Page Body"
            ],
            "expectedReadingOrder": [
                ["First Page Title", "First Page Body"],
                ["Second Page Title", "Second Page Body"],
                ["Third Page Title", "Third Page Body"]
            ],
            "notes": "代码生成的最小文字 PDF（合成样本，非真实中文样本）"
        }),
    );

    // S2：无标注样本（有效 PDF，不写标注文件），验证缺失标注时报告不崩溃且写入备注。
    write_sample(&samples, "S2-unlabeled.pdf", &outline_pdf());

    // S3：两页 + 两级书签。
    write_sample(&samples, "S3-synthetic-outline.pdf", &outline_pdf());
    write_label(
        &labels,
        "S3-synthetic-outline",
        serde_json::json!({
            "sampleId": "S3-synthetic-outline",
            "category": "S3",
            "expectedOutline": [
                {"title": "Chapter 1", "level": 1, "page": 0},
                {"title": "Section 1.1", "level": 2, "page": 1},
                {"title": "Chapter 2", "level": 1, "page": 1}
            ],
            "notes": "代码生成的多级书签 PDF（合成样本）"
        }),
    );

    // S4：超过本次运行 max_file_bytes（4096）的假 PDF，验证 metadata 预检直接 FILE_TOO_LARGE。
    let mut oversized = b"%PDF-1.4\n".to_vec();
    oversized.resize(8192, b'x');
    write_sample(&samples, "S4-oversized.pdf", &oversized);
    write_label(
        &labels,
        "S4-oversized",
        serde_json::json!({
            "sampleId": "S4-oversized",
            "category": "S4",
            "expectedError": "FILE_TOO_LARGE",
            "notes": "烟测使用 max_file_bytes=4096，真实 S4 样本应 >512MiB"
        }),
    );

    // S7：需要密码的加密 PDF。
    write_sample(&samples, "S7-encrypted.pdf", &encrypted_pdf());
    write_label(
        &labels,
        "S7-encrypted",
        serde_json::json!({
            "sampleId": "S7-encrypted",
            "category": "S7",
            "expectedError": "UNSUPPORTED_FORMAT",
            "expectedErrorReason": "encrypted"
        }),
    );

    // S7：截断 PDF（切在第一个对象字典中间，连同 xref/trailer 全部缺失）。
    let full = text_pdf();
    let truncated = &full[..full.len() / 16];
    write_sample(&samples, "S7-truncated.pdf", truncated);
    write_label(
        &labels,
        "S7-truncated",
        serde_json::json!({
            "sampleId": "S7-truncated",
            "category": "S7",
            "expectedError": "PARSE_FAILED"
        }),
    );

    // S7：随机字节。
    let mut random = b"not a pdf random bytes: ".to_vec();
    let mut state: u32 = 0x1234_5678;
    for _ in 0..2048 {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        random.push((state & 0xff) as u8);
    }
    write_sample(&samples, "S7-random.pdf", &random);
    write_label(
        &labels,
        "S7-random",
        serde_json::json!({
            "sampleId": "S7-random",
            "category": "S7",
            "expectedError": "PARSE_FAILED"
        }),
    );

    (samples, labels)
}

fn sample_by_id<'a>(report: &'a BenchReport, id: &str) -> &'a bench_support::SampleReport {
    report
        .samples
        .iter()
        .find(|s| s.sample_id == id)
        .unwrap_or_else(|| panic!("报告中缺少样本 {id}"))
}

#[test]
fn bench_smoke_runs_full_pipeline_and_reports_all_fields() {
    let root = make_temp_dir("smoke");
    let (samples_dir, labels_dir) = prepare_fixtures(&root);

    let mut options = BenchOptions::new(&samples_dir);
    options.labels_dir = Some(labels_dir.clone());
    options.limits = QuireLimits::default();
    // 降低文件大小上限，避免烟测真的写入 >512MiB 的 S4 样本；真实压测应使用默认值。
    options.limits.max_file_bytes = 4096;
    options.run_200_turns = true;
    options.max_samples = None;

    let report = run_bench(&options).expect("bench smoke 应运行成功");
    assert_eq!(report.engine, "hayro-lopdf");
    assert!(report.build_mode == "debug" || report.build_mode == "release");
    assert!(
        report.environment.cpu.contains("unknown") || !report.environment.cpu.is_empty(),
        "CPU 信息不能为空"
    );
    assert_eq!(report.main_thread_block, "notMeasured");
    assert_eq!(report.summary.main_thread_block, "notMeasured");

    // 覆盖 / 缺失类别：S1、S2、S3、S4、S7 已覆盖；S5、S6、S8 缺失。
    assert_eq!(
        report.covered_categories,
        vec!["S1", "S2", "S3", "S4", "S7"],
        "覆盖类别"
    );
    assert_eq!(
        report.missing_categories,
        vec!["S5", "S6", "S8"],
        "缺失类别"
    );
    assert_eq!(report.summary.sample_count, 7);
    assert_eq!(
        report.summary.expected_error_sample_count, 4,
        "各样本状态：{:?}",
        report
            .samples
            .iter()
            .map(|s| (&s.sample_id, &s.status, &s.error_code, &s.expected_error_matched))
            .collect::<Vec<_>>()
    );
    assert_eq!(report.summary.panic_count, 0, "不应有 panic 泄漏");
    assert_eq!(report.summary.verdicts.panic_leak, Verdict::Pass);
    assert_eq!(
        report.summary.verdicts.main_thread_block,
        Verdict::NotMeasured,
        "主线程阻塞必须为 notMeasured"
    );

    // S1：文字准确率 / 阅读顺序 / 方案 A/B / 会话重建 / 200 次翻页。
    let s1 = sample_by_id(&report, "S1-synthetic-text");
    assert_eq!(s1.status, "ok", "S1 应成功打开：{:?}", s1.notes);
    assert_eq!(s1.page_count, 3);
    assert_eq!(s1.per_page_render_ms.len(), 3);
    assert!(s1.first_screen_ms.is_some());
    assert!(s1.cache_hit_turn_p95_ms.is_some());
    assert!(s1.scheme_a_total_ms.is_some());
    assert!(s1.scheme_b_total_ms.is_some());
    assert!(s1.hayro_session_rebuilds >= 1, "渲染池应至少建立一次 hayro 会话");
    assert!(s1.text_accuracy.expect("S1 应有文本准确率") >= 0.98, "text_accuracy={:?}", s1.text_accuracy);
    assert!(s1.reading_order_accuracy.expect("S1 应有阅读顺序") >= 0.95);
    assert!(s1.unmapped_glyph_ratio.is_some());
    assert!(s1.memory_growth_ratio_200_turns.is_some() || cfg!(not(any(windows, target_os = "linux"))));
    assert_eq!(s1.verdicts.text_accuracy, Verdict::Pass);
    assert_eq!(s1.verdicts.reading_order_accuracy, Verdict::Pass);

    // S2：缺少标注仍能跑完，记录备注且准确率为空。
    let s2 = sample_by_id(&report, "S2-unlabeled");
    assert_eq!(s2.status, "ok");
    assert!(s2.text_accuracy.is_none());
    assert!(s2.notes.iter().any(|n| n.contains("缺少标注文件")));
    assert_eq!(s2.verdicts.text_accuracy, Verdict::NotMeasured);

    // S3：大纲标题 / 层级 / 跳转页码。
    let s3 = sample_by_id(&report, "S3-synthetic-outline");
    assert_eq!(s3.status, "ok");
    assert_eq!(s3.outline_title_accuracy, Some(1.0), "大纲标题 {:?}", s3.notes);
    assert_eq!(s3.outline_levels_correct, Some(true), "大纲层级 {:?}", s3.notes);
    assert_eq!(s3.outline_jump_page_accuracy, Some(1.0));
    assert_eq!(s3.verdicts.outline_title_accuracy, Verdict::Pass);
    assert_eq!(s3.verdicts.outline_jump_page_accuracy, Verdict::Pass);

    // S4：超限文件在读取内容前被拒绝，返回 FILE_TOO_LARGE。
    let s4 = sample_by_id(&report, "S4-oversized");
    assert_eq!(s4.status, "expectedError");
    assert_eq!(s4.error_code.as_deref(), Some("FILE_TOO_LARGE"));
    assert_eq!(s4.expected_error_matched, Some(true));
    assert!(s4.handled_as_expected);
    assert_eq!(s4.verdicts.malformed_handling, Verdict::Pass);
    assert!(s4.peak_memory_bytes.is_none(), "未读入内容不应记录渲染峰值内存");

    // S7：加密 → UNSUPPORTED_FORMAT（reason=encrypted）；截断 / 随机字节 → PARSE_FAILED。
    let encrypted = sample_by_id(&report, "S7-encrypted");
    assert_eq!(encrypted.status, "expectedError");
    assert_eq!(encrypted.error_code.as_deref(), Some("UNSUPPORTED_FORMAT"));
    assert_eq!(encrypted.error_reason.as_deref(), Some("encrypted"));
    assert_eq!(encrypted.expected_error_matched, Some(true));
    assert_eq!(encrypted.verdicts.malformed_handling, Verdict::Pass);

    for id in ["S7-truncated", "S7-random"] {
        let s = sample_by_id(&report, id);
        assert_eq!(s.status, "expectedError", "{id} 应为预期错误：{:?}", s.notes);
        assert_eq!(s.error_code.as_deref(), Some("PARSE_FAILED"), "{id}");
        assert_eq!(s.expected_error_matched, Some(true), "{id}");
        assert!(s.handled_as_expected, "{id}");
        assert_eq!(s.panic_count, 0, "{id}");
        assert_eq!(s.verdicts.malformed_handling, Verdict::Pass, "{id}");
    }
    assert_eq!(report.summary.verdicts.malformed_handling, Verdict::Pass);
    assert_eq!(report.summary.verdicts.text_accuracy, Verdict::Pass);
    assert_eq!(report.summary.verdicts.reading_order_accuracy, Verdict::Pass);
    assert_eq!(report.summary.verdicts.outline_title_accuracy, Verdict::Pass);
    assert_eq!(report.summary.verdicts.outline_jump_page_accuracy, Verdict::Pass);
    assert!(
        report
            .notes
            .iter()
            .any(|n| n.contains("max_file_bytes") && n.contains("4096")),
        "降级 max_file_bytes 应在备注中说明：{:?}",
        report.notes
    );

    // 总体结论为三种枚举之一；合成小样本应达到 Go。
    assert!(
        matches!(
            report.overall.conclusion,
            Conclusion::Go | Conclusion::LocalFallback | Conclusion::EvaluatePdfium
        ),
        "非法结论"
    );
    assert_eq!(
        report.overall.conclusion,
        Conclusion::Go,
        "合成小样本应达到 Go；reasons={:?}",
        report.overall.reasons
    );

    // JSON 字段完整：所有必需字段都出现在序列化结果里（允许值为 null）。
    let json = serde_json::to_value(&report).expect("报告应可序列化");
    for key in [
        "schemaVersion",
        "generatedAtUnixSecs",
        "engine",
        "buildMode",
        "environment",
        "samplesDir",
        "mainThreadBlock",
        "samples",
        "coveredCategories",
        "missingCategories",
        "summary",
        "overall",
    ] {
        assert!(json.get(key).is_some(), "报告缺少顶层字段 {key}");
    }
    for key in ["os", "arch", "cpu", "totalMemoryBytes", "processRssBytes"] {
        assert!(
            json["environment"].get(key).is_some(),
            "environment 缺少字段 {key}"
        );
    }
    let summary = &json["summary"];
    for key in [
        "sampleCount",
        "okSampleCount",
        "expectedErrorSampleCount",
        "firstScreenP50Ms",
        "firstScreenP95Ms",
        "cacheHitTurnP95Ms",
        "memoryPeakBytes",
        "memoryGrowthRatio200Turns",
        "textAccuracy",
        "readingOrderAccuracy",
        "unmappedGlyphRatio",
        "outlineTitleAccuracy",
        "outlineLevelsCorrect",
        "outlineJumpPageAccuracy",
        "schemeATotalMs",
        "schemeBTotalMs",
        "hayroSessionRebuilds",
        "panicCount",
        "mainThreadBlock",
        "verdicts",
    ] {
        assert!(summary.get(key).is_some(), "summary 缺少字段 {key}");
    }
    let verdicts = &summary["verdicts"];
    for key in [
        "firstScreen",
        "cacheHitTurn",
        "peakMemory",
        "memoryGrowth200Turns",
        "textAccuracy",
        "readingOrderAccuracy",
        "unmappedGlyphRatio",
        "outlineTitleAccuracy",
        "outlineJumpPageAccuracy",
        "panicLeak",
        "malformedHandling",
        "mainThreadBlock",
    ] {
        let value = verdicts
            .get(key)
            .unwrap_or_else(|| panic!("verdicts 缺少字段 {key}"));
        let s = value.as_str().unwrap_or("");
        assert!(
            matches!(s, "Pass" | "Watch" | "Fallback" | "notMeasured"),
            "指标 {key} 判定值非法：{s}"
        );
    }
    assert_eq!(verdicts["mainThreadBlock"], "notMeasured");
    let sample0 = &json["samples"][0];
    for key in [
        "sampleId",
        "category",
        "engine",
        "status",
        "errorCode",
        "panicCount",
        "pageCount",
        "perPageRenderMs",
        "firstScreenMs",
        "cacheHitTurnP95Ms",
        "peakMemoryBytes",
        "memoryGrowthRatio200Turns",
        "textAccuracy",
        "readingOrderAccuracy",
        "unmappedGlyphRatio",
        "outlineTitleAccuracy",
        "outlineLevelsCorrect",
        "outlineJumpPageAccuracy",
        "schemeATotalMs",
        "schemeBTotalMs",
        "hayroSessionRebuilds",
        "verdicts",
    ] {
        assert!(sample0.get(key).is_some(), "sample 缺少字段 {key}");
    }

    // 反序列化回读 + Markdown 输出。
    let text = serde_json::to_string_pretty(&report).unwrap();
    let roundtrip: BenchReport = serde_json::from_str(&text).expect("报告应可反序列化");
    assert_eq!(roundtrip.samples.len(), report.samples.len());
    let markdown = render_markdown(&report);
    assert!(markdown.contains("# Quire 纯 Rust PDF 压测报告"));
    assert!(markdown.contains("总体结论"));
    assert!(markdown.contains("S7-encrypted"));
    assert!(markdown.contains("notMeasured"));
    assert!(markdown.contains("S5, S6, S8"));
    assert!(markdown.contains("方案 A 总耗时"));

    if std::env::var_os("QUIRE_BENCH_KEEP_FIXTURES").is_some() {
        println!("保留烟测样本目录：{}", root.display());
    } else {
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn bench_smoke_missing_samples_dir_is_reported_as_error() {
    let options = BenchOptions::new(PathBuf::from("definitely-not-a-real-samples-dir"));
    let err = run_bench(&options).expect_err("缺失样本目录应返回 Err");
    assert!(err.contains("无法读取样本目录"), "err={err}");
}

#[test]
fn bench_smoke_empty_samples_dir_reports_missing_categories() {
    let root = make_temp_dir("empty");
    let options = BenchOptions::new(&root);
    let report = run_bench(&options).expect("空目录应返回空报告而不是 Err");
    assert_eq!(report.summary.sample_count, 0);
    assert!(report.covered_categories.is_empty());
    assert_eq!(report.missing_categories, vec!["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]);
    assert_eq!(report.summary.main_thread_block, "notMeasured");
    assert!(report
        .notes
        .iter()
        .any(|n| n.contains("缺少以下样本类别")));
    let _ = fs::remove_dir_all(&root);
}