//! M1-T1 契约测试：错误码、错误体、预算与编码。

use quire_core::{
    AppError, DecodedText, DocId, ErrorCode, QuireLimits, Rev, decode_text, fit_scale, needs_tiles,
};
use serde_json::json;

#[test]
fn error_codes_serialize_to_screaming_snake_case() {
    let cases = [
        (ErrorCode::FileTooLarge, "FILE_TOO_LARGE"),
        (ErrorCode::UnsupportedFormat, "UNSUPPORTED_FORMAT"),
        (ErrorCode::ParseFailed, "PARSE_FAILED"),
        (ErrorCode::RenderTimeout, "RENDER_TIMEOUT"),
        (ErrorCode::BudgetExceeded, "BUDGET_EXCEEDED"),
        (ErrorCode::SnapshotGone, "SNAPSHOT_GONE"),
        (ErrorCode::RenderCancelled, "RENDER_CANCELLED"),
        (ErrorCode::IoError, "IO_ERROR"),
        (ErrorCode::EncodingError, "ENCODING_ERROR"),
        (ErrorCode::InvalidArgument, "INVALID_ARGUMENT"),
    ];
    for (code, expected) in cases {
        assert_eq!(serde_json::to_string(&code).unwrap(), format!("\"{expected}\""));
    }
}

#[test]
fn error_payload_shape_and_optional_details() {
    let v = serde_json::to_value(AppError::io("读取失败")).unwrap();
    assert_eq!(v["code"], "IO_ERROR");
    assert_eq!(v["retryable"], true);
    assert_eq!(v["message"], "读取失败");
    assert!(v.get("details").is_none(), "details 为 None 时不能输出该字段");

    let v = serde_json::to_value(AppError::file_too_large(600, 512)).unwrap();
    assert_eq!(v["code"], "FILE_TOO_LARGE");
    assert_eq!(v["retryable"], false);
    assert_eq!(v["details"]["sizeBytes"], 600);
    assert_eq!(v["details"]["limitBytes"], 512);

    let v = serde_json::to_value(AppError::render_cancelled()).unwrap();
    assert_eq!(v["code"], "RENDER_CANCELLED");
    assert_eq!(v["retryable"], false);
}

#[test]
fn encrypted_and_panic_errors_carry_reason() {
    let encrypted = AppError::encrypted_pdf();
    assert_eq!(encrypted.code(), ErrorCode::UnsupportedFormat);
    assert!(!encrypted.retryable());
    let v = serde_json::to_value(&encrypted).unwrap();
    assert_eq!(v["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(v["details"]["reason"], "encrypted");
    assert!(!v["message"].as_str().unwrap().is_empty());

    let panic = AppError::parse_panic();
    assert_eq!(panic.code(), ErrorCode::ParseFailed);
    let v = serde_json::to_value(&panic).unwrap();
    assert_eq!(v["details"]["reason"], "panic");
    assert!(!v["retryable"].as_bool().unwrap());
}

#[test]
fn retryable_table_matches_contract() {
    let retryable = [
        AppError::render_timeout(15_000),
        AppError::budget_exceeded(10, 5),
        AppError::snapshot_gone(1, 1),
        AppError::io("x"),
    ];
    for err in &retryable {
        assert!(err.retryable(), "{:?} 应该 retryable", err.code());
    }
    let fatal = [
        AppError::file_too_large(10, 5),
        AppError::unsupported_format("x"),
        AppError::encrypted_pdf(),
        AppError::parse_failed("x"),
        AppError::parse_panic(),
        AppError::render_cancelled(),
        AppError::encoding("x"),
        AppError::invalid_argument("x"),
    ];
    for err in &fatal {
        assert!(!err.retryable(), "{:?} 不应 retryable", err.code());
    }
}

#[test]
fn budget_exceeded_details_carry_pinned_and_limit() {
    let v = serde_json::to_value(AppError::budget_exceeded(700, 512)).unwrap();
    assert_eq!(v["code"], "BUDGET_EXCEEDED");
    assert_eq!(v["retryable"], true);
    assert_eq!(v["details"]["pinnedBytes"], 700);
    assert_eq!(v["details"]["limitBytes"], 512);
}

#[test]
fn decoded_text_shape_is_camel_case() {
    let d = DecodedText {
        text: "hi".into(),
        encoding: "UTF-8".into(),
        had_replacement_chars: false,
    };
    let v = serde_json::to_value(&d).unwrap();
    assert_eq!(v, json!({"text": "hi", "encoding": "UTF-8", "hadReplacementChars": false}));
}

#[test]
fn ids_are_transparent_numbers_in_json() {
    assert_eq!(serde_json::to_string(&DocId(7)).unwrap(), "7");
    assert_eq!(serde_json::to_string(&Rev(2)).unwrap(), "2");
    let id: DocId = serde_json::from_str("7").unwrap();
    let rev: Rev = serde_json::from_str("2").unwrap();
    assert_eq!((id, rev), (DocId(7), Rev(2)));
}

#[test]
fn decode_utf8_with_and_without_bom() {
    let mut with_bom = vec![0xEF, 0xBB, 0xBF];
    with_bom.extend_from_slice("你好 Quire".as_bytes());
    let d = decode_text(&with_bom);
    assert_eq!(d.text, "你好 Quire");
    assert_eq!(d.encoding, "UTF-8");
    assert!(!d.had_replacement_chars);

    let d = decode_text("你好 Quire".as_bytes());
    assert_eq!(d.text, "你好 Quire");
    assert_eq!(d.encoding, "UTF-8");
    assert!(!d.had_replacement_chars);
}

#[test]
fn decode_utf16_le_and_be_with_bom() {
    let mut le = vec![0xFF, 0xFE];
    for u in "中文AB".encode_utf16() {
        le.extend_from_slice(&u.to_le_bytes());
    }
    let d = decode_text(&le);
    assert_eq!(d.text, "中文AB");
    assert_eq!(d.encoding, "UTF-16LE");
    assert!(!d.had_replacement_chars);

    let mut be = vec![0xFE, 0xFF];
    for u in "中文AB".encode_utf16() {
        be.extend_from_slice(&u.to_be_bytes());
    }
    let d = decode_text(&be);
    assert_eq!(d.text, "中文AB");
    assert_eq!(d.encoding, "UTF-16BE");
    assert!(!d.had_replacement_chars);
}

#[test]
fn decode_gbk_and_gb18030_chinese() {
    // "中文测试" 的 GBK 字节（同时是合法 GB18030）
    let gbk = [0xD6u8, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4];
    let d = decode_text(&gbk);
    assert_eq!(d.text, "中文测试");
    assert_eq!(d.encoding, "GB18030");
    assert!(!d.had_replacement_chars);

    // U+20BB7 的 GB18030 四字节编码：95 34 B2 35
    let d = decode_text(&[0x95, 0x34, 0xB2, 0x35]);
    assert_eq!(d.text, "\u{20BB7}");
    assert_eq!(d.encoding, "GB18030");
    assert!(!d.had_replacement_chars);
}

#[test]
fn decode_ascii_and_empty() {
    let d = decode_text(b"plain ascii");
    assert_eq!(d.text, "plain ascii");
    assert_eq!(d.encoding, "UTF-8");
    assert!(!d.had_replacement_chars);

    let d = decode_text(b"");
    assert_eq!(d.text, "");
    assert_eq!(d.encoding, "UTF-8");
    assert!(!d.had_replacement_chars);
}

#[test]
fn decode_invalid_bytes_marks_replacement_without_panicking() {
    // 截断的双字节序列 / 未完成的四字节序列在 GB18030 下都非法
    for bytes in [&[0xD6u8][..], &[0x81, 0x30][..], &[0xFF, 0xFF][..]] {
        let d = decode_text(bytes);
        assert!(d.had_replacement_chars, "非法字节序列必须标记替换字符: {bytes:?}");
        assert!(!d.text.is_empty());
    }
}

#[test]
fn limits_defaults_match_landing_pack() {
    let l = QuireLimits::default();
    assert_eq!(l.max_file_bytes, 512 * 1024 * 1024);
    assert_eq!(l.max_page_pixels, 32_000_000);
    assert_eq!(l.max_snapshot_pool_bytes, 512 * 1024 * 1024);
    assert_eq!(l.max_render_cache_bytes, 256 * 1024 * 1024);
    assert_eq!(l.max_inflight_render_bytes, 256 * 1024 * 1024);
    assert_eq!(l.render_timeout_ms, 15_000);
    assert!((2..=4).contains(&l.render_threads));
    assert_eq!(l.lopdf_max_decompressed_bytes, 64 * 1024 * 1024);
    assert_eq!(l.prefetch_adjacent_pages, 1);
}

#[test]
fn limits_partial_json_override_keeps_other_defaults() {
    let (l, warnings) = QuireLimits::from_json_str(r#"{"renderTimeoutMs": 5000}"#).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(l.render_timeout_ms, 5000);
    assert_eq!(l.max_file_bytes, QuireLimits::default().max_file_bytes);

    let (l, warnings) = QuireLimits::from_json_str(r#"{"max_file_bytes": 1024, "render_threads": 2}"#).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(l.max_file_bytes, 1024);
    assert_eq!(l.render_threads, 2);
}

#[test]
fn limits_invalid_values_fall_back_to_default_and_warn() {
    let def = QuireLimits::default();
    let (l, warnings) =
        QuireLimits::from_json_str(r#"{"maxPagePixels": 0, "renderTimeoutMs": -5, "prefetchAdjacentPages": 0}"#)
            .unwrap();
    assert_eq!(l.max_page_pixels, def.max_page_pixels);
    assert_eq!(l.render_timeout_ms, def.render_timeout_ms);
    assert_eq!(l.prefetch_adjacent_pages, def.prefetch_adjacent_pages);
    assert_eq!(warnings.len(), 3);
}

#[test]
fn fit_scale_normal_page_is_not_downsampled() {
    let limits = QuireLimits::default();
    let eff = fit_scale(595.0, 842.0, 1.5, &limits);
    assert!((eff - 1.5).abs() < 1e-6, "A4@1.5x 不应降采样: {eff}");
    assert!(!needs_tiles(595.0, 842.0, 1.5, &limits));
}

#[test]
fn fit_scale_caps_target_pixels() {
    let limits = QuireLimits::default();
    let eff = fit_scale(595.0, 842.0, 20.0, &limits);
    assert!(eff < 20.0, "超大 scale 必须降采样");
    let pixels = (595.0f64 * eff as f64).ceil() * (842.0f64 * eff as f64).ceil();
    assert!(
        pixels <= limits.max_page_pixels as f64,
        "输出像素 {pixels} 超过上限 {}",
        limits.max_page_pixels
    );
}

#[test]
fn fit_scale_caps_single_side_to_65535() {
    let limits = QuireLimits::default();
    let eff = fit_scale(200_000.0, 100.0, 2.0, &limits);
    let w = (200_000.0f64 * eff as f64).ceil();
    let h = (100.0f64 * eff as f64).ceil();
    assert!(w <= 65535.0, "单边宽度 {w} 超过 65535");
    assert!(h <= 65535.0, "单边高度 {h} 超过 65535");
}

#[test]
fn needs_tiles_detects_extreme_pages() {
    let limits = QuireLimits::default();
    assert!(!needs_tiles(595.0, 842.0, 4.0, &limits));
    // 极大页面：即便按像素预算降到最低，单页位图仍不可用
    assert!(needs_tiles(2_000_000.0, 2_000_000.0, 1.0, &limits));
}