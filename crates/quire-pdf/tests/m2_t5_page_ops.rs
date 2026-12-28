use std::sync::Arc;

use quire_core::AppError;
use quire_pdf::page_ops::{
    apply_ops, expected_count_from_ops, extract_pages, make_blank_pdf, permissions, post_check, PageOp,
};
use quire_pdf::PdfDoc;

fn load(bytes: &[u8]) -> lopdf::Document {
    lopdf::Document::load_mem(bytes).unwrap()
}

#[test]
fn rotate_sets_page_rotate_and_others_unchanged() {
    let bytes = make_blank_pdf(3);
    let (out, _) = apply_ops(&bytes, &[PageOp::Rotate { pages: vec![1], delta: 90 }]).unwrap();
    let doc = load(&out);
    let ids: Vec<_> = doc.get_pages().into_values().collect();
    let rot: Vec<i64> = ids
        .iter()
        .map(|id| doc.get_dictionary(*id).unwrap().get(b"Rotate").ok().and_then(|o| o.as_i64().ok()).unwrap_or(0))
        .collect();
    assert_eq!(rot, vec![0, 90, 0]);
    assert_eq!(post_check(&out, 3, &[1]).unwrap(), 3);
}

#[test]
fn delete_pages_and_reject_delete_all() {
    let bytes = make_blank_pdf(4);
    let (out, _) = apply_ops(&bytes, &[PageOp::Delete { pages: vec![1, 3] }]).unwrap();
    assert_eq!(load(&out).get_pages().len(), 2);
    assert_eq!(post_check(&out, 2, &[]).unwrap(), 2);
    let err = apply_ops(&bytes, &[PageOp::Delete { pages: vec![0, 1, 2, 3] }]).unwrap_err();
    match err {
        AppError::InvalidArgument { reason, .. } => assert_eq!(reason.as_deref(), Some("would_delete_all")),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn reorder_and_invalid_order() {
    let bytes = make_blank_pdf(3);
    let (out, _) = apply_ops(&bytes, &[PageOp::Reorder { order: vec![2, 0, 1] }]).unwrap();
    assert_eq!(load(&out).get_pages().len(), 3);
    assert_eq!(post_check(&out, 3, &[2]).unwrap(), 3);
    assert!(matches!(apply_ops(&bytes, &[PageOp::Reorder { order: vec![0, 0, 1] }]).unwrap_err(), AppError::InvalidArgument { .. }));
}

#[test]
fn merge_external_pdf_pages_and_render() {
    let dir = std::env::temp_dir().join(format!("quire-t5-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let ext_path = dir.join("ext.pdf");
    let ext = make_blank_pdf(2);
    std::fs::write(&ext_path, &ext).unwrap();
    let bytes = make_blank_pdf(2);
    let ops = vec![PageOp::Insert { at: 1, source_path: ext_path.to_string_lossy().to_string(), source_pages: Some(vec![1]) }];
    let expected = expected_count_from_ops(&bytes, &ops).unwrap();
    assert_eq!(expected, 3);
    let (out, warnings) = apply_ops(&bytes, &ops).unwrap();
    assert_eq!(post_check(&out, expected, &[1]).unwrap(), 3);
    assert!(warnings.contains(&"outlinesAdjusted".to_string()));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn extract_pages_order_and_subset() {
    let bytes = make_blank_pdf(4);
    let (out, _) = extract_pages(&bytes, &[3, 1]).unwrap();
    assert_eq!(load(&out).get_pages().len(), 2);
    assert_eq!(post_check(&out, 2, &[]).unwrap(), 2);
    assert!(matches!(extract_pages(&bytes, &[9]).unwrap_err(), AppError::InvalidArgument { .. }));
    assert!(matches!(extract_pages(&bytes, &[]).unwrap_err(), AppError::InvalidArgument { .. }));
}

#[test]
fn multi_step_ops_apply_in_order_and_original_untouched() {
    let dir = std::env::temp_dir().join(format!("quire-t5-multi-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let src = dir.join("src.pdf");
    let original = make_blank_pdf(5);
    std::fs::write(&src, &original).unwrap();
    let before = quire_store_fp(&std::fs::read(&src).unwrap());
    let ops = vec![
        PageOp::Delete { pages: vec![0] },
        PageOp::Reorder { order: vec![3, 1, 2, 0] },
        PageOp::Rotate { pages: vec![0, 1, 2, 3], delta: 270 },
    ];
    let bytes = std::fs::read(&src).unwrap();
    let (out, _) = apply_ops(&bytes, &ops).unwrap();
    assert_eq!(post_check(&out, 4, &[0, 1, 2, 3]).unwrap(), 4);
    assert_eq!(quire_store_fp(&std::fs::read(&src).unwrap()), before);
    let _ = std::fs::remove_dir_all(&dir);
}

fn quire_store_fp(b: &[u8]) -> String {
    blake3_hex(b)
}

fn blake3_hex(b: &[u8]) -> String {
    // 测试只需要稳定内容比较，使用简单哈希即可（不引入额外依赖）。
    let mut h: u64 = 0xcbf29ce484222325;
    for x in b {
        h ^= *x as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

#[test]
fn permissions_flags_and_signed_detection() {
    let bytes = make_blank_pdf(2);
    let p = permissions(&bytes);
    assert!(!p.encrypted && p.page_ops_allowed && p.overwrite_allowed);
    let mut signed = bytes.clone();
    signed.extend_from_slice(b"% /ByteRange");
    let p2 = permissions(&signed);
    assert!(p2.signed);
    assert!(p2.page_ops_allowed);
    assert!(!p2.overwrite_allowed);
    let enc = b"%PDF-1.7\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n";
    assert!(permissions(enc).encrypted);
    assert!(matches!(apply_ops(enc, &[]).unwrap_err(), AppError::UnsupportedFormat { .. }));
}

#[test]
fn post_check_rejects_broken_output() {
    let err = post_check(b"not a pdf", 1, &[]).unwrap_err();
    assert!(matches!(err, AppError::ParseFailed { reason: Some(r), .. } if r == "postCheckFailed"));
    let doc = PdfDoc::open(Arc::new(make_blank_pdf(1))).unwrap();
    assert_eq!(doc.page_count(), 1);
}