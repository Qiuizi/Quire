//! M3-T2 纯 Rust 层测试：坐标换算（Rotate / CropBox）、第三方批注保护、加密与签名守卫。

use lopdf::{dictionary, Document, Object, StringFormat};
use quire_pdf::page_ops::make_blank_pdf;
use quire_pdf::pdf_annot::{
    apply_annotations, count_quire_annots, inspect, validate_output, PdfAnnotInput,
};

fn input(id: &str, kind: &str, page: u32, rects: Vec<[f64; 4]>) -> PdfAnnotInput {
    PdfAnnotInput {
        id: id.into(),
        kind: kind.into(),
        color: "amber".into(),
        quote: "中文引用".into(),
        note: Some("中文笔记".into()),
        page: Some(page),
        rects,
    }
}

fn rotated_crop_pdf(rotate: i64, crop: [i64; 4]) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => Object::Array(vec![0.into(), 0.into(), 600.into(), 800.into()]),
        "CropBox" => Object::Array(crop.iter().map(|v| Object::Integer(*v)).collect()),
        "Rotate" => rotate,
    });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => Object::Array(vec![Object::Reference(page_id)]),
            "Count" => 1,
        }),
    );
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", Object::Reference(cat));
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn find_annot<'a>(doc: &'a Document, nm: &str) -> &'a lopdf::Dictionary {
    for page_id in doc.get_pages().into_values() {
        let page = doc.get_dictionary(page_id).unwrap();
        let arr = page.get(b"Annots").unwrap().as_array().unwrap();
        for obj in arr {
            let d = match obj {
                Object::Reference(r) => doc.get_dictionary(*r).unwrap(),
                Object::Dictionary(d) => d,
                _ => continue,
            };
            if let Ok(Object::String(bytes, _)) = d.get(b"NM") {
                if bytes == nm.as_bytes() {
                    return d;
                }
            }
        }
    }
    panic!("找不到注释 {nm}");
}

fn rect_of(d: &lopdf::Dictionary) -> Vec<f64> {
    d.get(b"Rect").unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap() as f64).collect()
}

#[test]
fn coordinates_rotate_zero_and_90_with_cropbox() {
    let pdf = rotated_crop_pdf(0, [50, 100, 450, 700]);
    let a = input("a1", "highlight", 1, vec![[0.1, 0.2, 0.5, 0.25]]);
    let (out, stats) = apply_annotations(&pdf, &[a], None, "Quire", "2026-12-28T10:20:30Z").unwrap();
    assert_eq!(stats.written, 1);
    let doc = Document::load_mem(&out).unwrap();
    let d = find_annot(&doc, "quire-ann-a1");
    // CropBox 400x600；x=50+40=90, x2=50+0.6*400=290；y 左下：top=700-0.2*600=580, bottom=700-0.45*600=430。
    let r = rect_of(d);
    assert!((r[0] - 90.0).abs() < 0.01, "{r:?}");
    assert!((r[1] - 430.0).abs() < 0.01, "{r:?}");
    assert!((r[2] - 290.0).abs() < 0.01, "{r:?}");
    assert!((r[3] - 580.0).abs() < 0.01, "{r:?}");
    let nm = d.get(b"NM").unwrap().as_str().unwrap();
    assert_eq!(nm, b"quire-ann-a1");
    let m = d.get(b"M").unwrap().as_str().unwrap();
    assert_eq!(m, b"D:20261228102030Z");
    let t = d.get(b"T").unwrap();
    let Object::String(tb, _) = t else { panic!() };
    assert_eq!(&tb[..2], &[0xFE, 0xFF]);
    // QuadPoints: 左上、右上、左下、右下
    let q: Vec<f64> = d
        .get(b"QuadPoints")
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o.as_float().unwrap() as f64)
        .collect();
    assert_eq!(q, vec![90.0, 580.0, 290.0, 580.0, 90.0, 430.0, 290.0, 430.0]);

    // Rotate 90 + CropBox [50 100 450 700]：显示框 600x400。
    let pdf90 = rotated_crop_pdf(90, [50, 100, 450, 700]);
    let (out90, _) = apply_annotations(
        &pdf90,
        &[input("b1", "underline", 1, vec![[0.0, 0.0, 0.5, 0.5]])],
        None,
        "Quire",
        "2026-12-28T10:20:30Z",
    )
    .unwrap();
    let doc90 = Document::load_mem(&out90).unwrap();
    let d90 = find_annot(&doc90, "quire-ann-b1");
    let r90 = rect_of(d90);
    // 显示框左上 (0,0) → PDF (right=450, bottom+0=100)；显示框中心 (300,200) → (450-200=250, 100+300=400)。
    assert!((r90[0] - 250.0).abs() < 0.01, "{r90:?}");
    assert!((r90[1] - 100.0).abs() < 0.01, "{r90:?}");
    assert!((r90[2] - 450.0).abs() < 0.01, "{r90:?}");
    assert!((r90[3] - 400.0).abs() < 0.01, "{r90:?}");
    validate_output(&out90, 1, 1, 0, &[1], 4).unwrap();
}

#[test]
fn third_party_annotations_preserved_and_encrypted_signed_guards() {
    let base = make_blank_pdf(1);
    let mut doc = Document::load_mem(&base).unwrap();
    let third_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Text",
        "Rect" => Object::Array(vec![10.into(), 10.into(), 30.into(), 30.into()]),
        "Contents" => Object::String(b"Third party".to_vec(), StringFormat::Literal),
        "NM" => Object::String(b"acrobat-note-1".to_vec(), StringFormat::Literal),
    });
    let page_id = *doc.get_pages().values().next().unwrap();
    doc.get_dictionary_mut(page_id)
        .unwrap()
        .set("Annots", Object::Array(vec![Object::Reference(third_id)]));
    let mut with_third = Vec::new();
    doc.save_to(&mut with_third).unwrap();

    let entries = vec![
        input("h1", "highlight", 1, vec![[0.1, 0.1, 0.3, 0.1]]),
        input("u1", "underline", 1, vec![[0.1, 0.3, 0.3, 0.1]]),
        input("s1", "strikeout", 1, vec![[0.1, 0.5, 0.3, 0.1]]),
        input("n1", "note", 1, vec![[0.8, 0.8, 0.05, 0.05]]),
    ];
    let (out1, stats1) =
        apply_annotations(&with_third, &entries, None, "Quire", "2026-12-28T00:00:00Z").unwrap();
    assert_eq!(stats1.written, 4);
    assert_eq!(stats1.preserved_third_party, 1);
    assert_eq!(count_quire_annots(&out1).unwrap(), 4);
    // 第三方对象内容逐字节保留。
    let doc1 = Document::load_mem(&out1).unwrap();
    assert!(doc1.objects.contains_key(&third_id));
    assert_eq!(
        doc1.get_dictionary(third_id)
            .unwrap()
            .get(b"NM")
            .unwrap()
            .as_str()
            .unwrap(),
        b"acrobat-note-1"
    );
    validate_output(&out1, 1, 4, 1, &[1], 10).unwrap();

    // 连续导出 3 次：quire-ann 数不变，第三方保留。
    let mut current = out1.clone();
    for _ in 0..2 {
        let (next, s) =
            apply_annotations(&current, &entries, None, "Quire", "2026-12-28T00:00:00Z").unwrap();
        assert_eq!(s.removed_previous, 4);
        assert_eq!(s.written, 4);
        assert_eq!(s.preserved_third_party, 1);
        assert_eq!(count_quire_annots(&next).unwrap(), 4);
        current = next;
    }

    // area 跳过 + warning。
    let (_, area_stats) = apply_annotations(
        &base,
        &[input("area1", "area", 1, vec![[0.1, 0.1, 0.2, 0.2]])],
        None,
        "Quire",
        "2026-12-28T00:00:00Z",
    )
    .unwrap();
    assert_eq!(area_stats.written, 0);
    assert_eq!(area_stats.skipped[0].reason, "areaNotSupported");
    assert!(area_stats.warnings.contains(&"areaSkipped".into()));

    // 签名 warning：Catalog 含 /ByteRange 标记时允许导出但 warning "signed"。
    let mut sdoc = Document::load_mem(&base).unwrap();
    let cat_id = sdoc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    sdoc.get_dictionary_mut(cat_id)
        .unwrap()
        .set("ByteRange", Object::Integer(0));
    let mut sig_pdf = Vec::new();
    sdoc.save_to(&mut sig_pdf).unwrap();
    assert!(sig_pdf.windows(10).any(|w| w == b"/ByteRange"));
    let rep_signed = inspect(&sig_pdf, &entries).unwrap();
    assert!(rep_signed.signed);
    assert!(rep_signed.export_allowed);
    assert_eq!(rep_signed.reason.as_deref(), Some("signed"));
    let (_, signed_stats) =
        apply_annotations(&sig_pdf, &entries, None, "Quire", "2026-12-28T00:00:00Z").unwrap();
    assert!(signed_stats.warnings.contains(&"signed".into()));

    // 加密 PDF 守卫（/Encrypt 原始字节检测，与 M2 一致）。
    let mut enc = base.clone();
    enc.extend_from_slice(b"\n% /Encrypt 9 0 R\n");
    let err = apply_annotations(&enc, &entries, None, "Quire", "2026-12-28T00:00:00Z").unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::UnsupportedFormat);
    let rep_enc = inspect(&enc, &entries).unwrap();
    assert!(rep_enc.encrypted);
    assert!(!rep_enc.export_allowed);
    assert_eq!(rep_enc.reason.as_deref(), Some("encrypted"));
}