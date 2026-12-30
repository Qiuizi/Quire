//! v0.4.0 B14 测试：参数、范围、旧调用兼容、取消清理、路径校验、PDF 源选页/批注/fit。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use quire_core::AppError;

use crate::commands_v40_pdf::*;
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn tmp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "quire-b14-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// 构造一个最小可用的 PDF（页面数、每页 MediaBox 由参数决定，内容写文本标记）。
fn make_pdf(pages: &[(f32, f32, &str)]) -> Vec<u8> {
    use lopdf::{dictionary, Document, Object, Stream};
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let mut page_ids: Vec<Object> = Vec::new();
    for (w, h, label) in pages {
        let content = format!("BT /F1 18 Tf 20 20 Td ({label}) Tj ET");
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), (*w as f64).into(), (*h as f64).into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font_id } },
            "Contents" => content_id,
        });
        page_ids.push(page_id.into());
    }
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => page_ids.clone(),
            "Count" => page_ids.len() as i64,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn write_text_doc(dir: &std::path::Path, name: &str, body: &str) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, body).unwrap();
    p
}

fn setup_backend(dir: &std::path::Path) -> (Arc<M2Backend>, AppCtx) {
    let ctx = AppState::new(quire_core::QuireLimits::default()).ctx();
    let backend = Arc::new(M2Backend::open(dir.join("appdata")).unwrap());
    (backend, ctx)
}

fn register_pdf(ctx: &AppCtx, path: &std::path::Path) -> (u64, u32) {
    let opened = ctx.snapshots.open(path).expect("open pdf snapshot");
    (opened.doc_id.0, opened.rev.0)
}

fn register_text(ctx: &AppCtx, path: &std::path::Path) -> (u64, u32) {
    let opened = ctx.snapshots.open(path).expect("open text snapshot");
    (opened.doc_id.0, opened.rev.0)
}

#[test]
fn pdf_source_export_old_four_arg_style_defaults_and_range() {
    let dir = tmp_dir("pdf-src");
    let (backend, ctx) = setup_backend(&dir);
    let src = dir.join("sample.pdf");
    let bytes = make_pdf(&[(300.0, 400.0, "P1"), (300.0, 400.0, "P2"), (300.0, 400.0, "P3")]);
    std::fs::write(&src, &bytes).unwrap();
    let (doc_id, rev) = register_pdf(&ctx, &src);

    // 旧四参数调用语义：只传 targetPath + overwriteExisting，其余为 None。
    let target = dir.join("out-all.pdf");
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let res = rt.block_on(print_export_pdf_impl(
        None,
        ctx.clone(),
        backend.clone(),
        doc_id,
        rev,
        target.display().to_string(),
        Some(false),
        None,
        None,
        None,
        None,
    )).expect("legacy-style export should work");
    assert_eq!(res.page_count, 3);
    assert_eq!(res.target_path, target.display().to_string());
    assert!(res.bytes > 100);
    assert!(target.is_file());
    assert!(crate::commands_v40_create::is_written_path(&target));

    // 目标存在未覆盖 -> TARGET_EXISTS
    let err = rt.block_on(print_export_pdf_impl(
        None,
        ctx.clone(),
        backend.clone(),
        doc_id,
        rev,
        target.display().to_string(),
        Some(false),
        None,
        None,
        None,
        None,
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["code"], "TARGET_EXISTS");

    // 页码范围 1,3 -> 2 页，原页面尺寸保留
    let target2 = dir.join("out-pages.pdf");
    let opts = PdfExportOptions {
        range: Some(PdfExportRange::Pages { pages: "1, 3".into() }),
        ..Default::default()
    };
    let res2 = rt.block_on(print_export_pdf_impl(
        None,
        ctx.clone(),
        backend.clone(),
        doc_id,
        rev,
        target2.display().to_string(),
        None,
        None,
        Some(opts),
        None,
        None,
    )).unwrap();
    assert_eq!(res2.page_count, 2);
    let loaded = lopdf::Document::load(&target2).unwrap();
    assert_eq!(loaded.get_pages().len(), 2);

    // 范围越界 -> invalidPageRange
    let target3 = dir.join("out-bad.pdf");
    let bad = PdfExportOptions {
        range: Some(PdfExportRange::Current { current_page: 9 }),
        ..Default::default()
    };
    let err = rt.block_on(print_export_pdf_impl(
        None,
        ctx.clone(),
        backend.clone(),
        doc_id,
        rev,
        target3.display().to_string(),
        None,
        None,
        Some(bad),
        None,
        None,
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["details"]["reason"], "invalidPageRange");
    assert!(!target3.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_fit_to_paper_and_encrypted_and_signed_warnings() {
    let dir = tmp_dir("fit");
    let (backend, ctx) = setup_backend(&dir);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();

    let src = dir.join("fit.pdf");
    let bytes = make_pdf(&[(300.0, 400.0, "P1"), (300.0, 400.0, "P2")]);
    std::fs::write(&src, &bytes).unwrap();
    let (doc_id, rev) = register_pdf(&ctx, &src);
    let target = dir.join("fit-a4.pdf");
    let opts = PdfExportOptions {
        paper_size: Some("a4".into()),
        orientation: Some("portrait".into()),
        margins: Some(MarginsSetting::Mm(PdfMargins { top_mm: 20.0, bottom_mm: 20.0, left_mm: 20.0, right_mm: 20.0 })),
        fit_pdf_to_paper: Some(true),
        ..Default::default()
    };
    let res = rt.block_on(print_export_pdf_impl(
        None, ctx.clone(), backend.clone(), doc_id, rev,
        target.display().to_string(), None, None, Some(opts), None, None,
    )).unwrap();
    assert_eq!(res.page_count, 2);
    let doc = lopdf::Document::load(&target).unwrap();
    let page_id = *doc.get_pages().values().next().unwrap();
    let obj = doc.get_object(page_id).unwrap().as_dict().unwrap();
    let mb = obj.get(b"MediaBox").unwrap().as_array().unwrap();
    let w = mb[2].as_float().unwrap();
    let h = mb[3].as_float().unwrap();
    assert!((w - 595.2756).abs() < 0.5, "width={w}");
    assert!((h - 841.8898).abs() < 0.5, "height={h}");

    // 签名 warning
    let signed_bytes = {
        let mut b = make_pdf(&[(200.0, 200.0, "S1")]);
        b.extend_from_slice(b"\n% /ByteRange [0 1 2 3]");
        b
    };
    let signed_path = dir.join("signed.pdf");
    std::fs::write(&signed_path, &signed_bytes).unwrap();
    let (sd_id, sd_rev) = register_pdf(&ctx, &signed_path);
    let signed_target = dir.join("signed-out.pdf");
    let res = rt.block_on(print_export_pdf_impl(
        None, ctx.clone(), backend.clone(), sd_id, sd_rev,
        signed_target.display().to_string(), None, None, None, None, None,
    )).unwrap();
    assert!(res.warnings.iter().any(|w| w == "signed"));

    // 加密 PDF
    let enc_path = dir.join("enc.pdf");
    let mut enc = make_pdf(&[(200.0, 200.0, "E1")]);
    enc.extend_from_slice(b"\n% /Encrypt 1 0 R\n");
    std::fs::write(&enc_path, &enc).unwrap();
    let (ed, er) = register_pdf(&ctx, &enc_path);
    let enc_target = dir.join("enc-out.pdf");
    let err = rt.block_on(print_export_pdf_impl(
        None, ctx.clone(), backend.clone(), ed, er,
        enc_target.display().to_string(), None, None, None, None, None,
    )).unwrap_err();
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(v["details"]["reason"], "encrypted");
    // prepare 也要拒绝
    let err = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), ed, er, None, None, None, None,
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["details"]["reason"], "encrypted");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cancel_cleanup_leaves_no_partial_target() {
    let dir = tmp_dir("cancel");
    let (backend, ctx) = setup_backend(&dir);
    let src = dir.join("c.pdf");
    let bytes = make_pdf(&[(200.0, 200.0, "C1")]);
    std::fs::write(&src, &bytes).unwrap();
    let (doc_id, rev) = register_pdf(&ctx, &src);
    let target = dir.join("cancel-out.pdf");
    let flag = Arc::new(AtomicBool::new(true));
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let err = rt.block_on(print_export_pdf_impl(
        None, ctx.clone(), backend.clone(), doc_id, rev,
        target.display().to_string(), None, None, None, None, Some(flag),
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["code"], "RENDER_CANCELLED");
    assert!(!target.exists());
    let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".quire-pdf-tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "取消后不应留下临时文件");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn prepare_and_export_text_requires_export_id_for_docx_and_missing_html() {
    let dir = tmp_dir("prepare");
    let (backend, ctx) = setup_backend(&dir);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();

    // 文本可直接 prepare -> HTML 缓存文件生成，pageCount/sourcePageSize 为 null
    let txt = write_text_doc(&dir, "a.txt", "hello\nworld");
    let (doc_id, rev) = register_text(&ctx, &txt);
    let prep = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), doc_id, rev, None, None, None, None,
    )).unwrap();
    assert!(prep.page_count.is_none());
    assert!(prep.source_page_size.is_none());
    let html_path = backend.app_data_dir.join("cache").join("pdf-export").join(format!("{}.html", prep.export_id));
    assert!(html_path.is_file());
    let html = std::fs::read_to_string(&html_path).unwrap();
    assert!(html.contains("hello"));
    assert!(html.contains("Content-Security-Policy"));

    // PDF 源 prepare 返回原页数与原页面尺寸
    let pdf_path = dir.join("meta.pdf");
    let bytes = make_pdf(&[(300.0, 400.0, "M1"), (300.0, 400.0, "M2")]);
    std::fs::write(&pdf_path, &bytes).unwrap();
    let (pd, pr) = register_pdf(&ctx, &pdf_path);
    let pmeta = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), pd, pr, None, None, None, None,
    )).unwrap();
    assert_eq!(pmeta.page_count, Some(2));
    let sz = pmeta.source_page_size.unwrap();
    assert!((sz.width_mm - 105.8333).abs() < 0.1);
    assert!((sz.height_mm - 141.1111).abs() < 0.1);
    assert!(backend.app_data_dir.join("cache").join("pdf-export").join(format!("{}.html", pmeta.export_id)).exists() == false);

    // DOCX 缺 html -> INVALID_ARGUMENT
    let docx = write_text_doc(&dir, "a.docx", "not really docx");
    let (dd, dr) = register_text(&ctx, &docx);
    let err = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), dd, dr, None, None, None, None,
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["code"], "INVALID_ARGUMENT");

    // DOCX 不传 exportId 导出 -> INVALID_ARGUMENT
    let target = dir.join("docx.pdf");
    let err = rt.block_on(print_export_pdf_impl(
        None, ctx.clone(), backend.clone(), dd, dr,
        target.display().to_string(), None, None, None, None, None,
    )).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["details"]["reason"], "exportIdRequired");

    // submitted HTML 净化：script/外链移除，quire-asset 与 data: 保留
    let html = r#"<html><head><script>alert(1)</script></head><body>
        <img src="http://quire-asset.localhost/html/1/1/res/a.png">
        <img src="quire-asset:/html/1/1/res/b.png">
        <img src="data:image/png;base64,AAAA">
        <img src="https://evil.example/x.png">
        <img src="rel/local.png">
    </body></html>"#;
    let prep = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), dd, dr, Some(html.into()), Some(vec![0]), None, None,
    )).unwrap();
    let html_path = backend.app_data_dir.join("cache").join("pdf-export").join(format!("{}.html", prep.export_id));
    let out = std::fs::read_to_string(&html_path).unwrap();
    assert!(!out.contains("alert(1)"));
    assert!(!out.contains("<script"));
    assert!(out.contains("http://quire-asset.localhost/html/1/1/res/a.png"));
    assert!(out.contains("http://quire-asset.localhost/html/1/1/res/b.png"));
    assert!(out.contains("data:image/png;base64,AAAA"));
    assert!(!out.contains("https://evil.example"));
    assert!(!out.contains("rel/local.png"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pptx_and_unknown_unsupported() {
    let dir = tmp_dir("unsupported");
    let (backend, ctx) = setup_backend(&dir);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let p = write_text_doc(&dir, "a.pptx", "x");
    let (doc_id, rev) = register_text(&ctx, &p);
    let err = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), doc_id, rev, None, None, None, None,
    )).unwrap_err();
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(v["details"]["reason"], "platformUnsupported");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn preview_writes_cache_pdf_for_pdf_source() {
    let dir = tmp_dir("preview");
    let (backend, ctx) = setup_backend(&dir);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let p = dir.join("p.pdf");
    let bytes = make_pdf(&[(200.0, 200.0, "A"), (200.0, 200.0, "B"), (200.0, 200.0, "C")]);
    std::fs::write(&p, &bytes).unwrap();
    let (doc_id, rev) = register_pdf(&ctx, &p);
    let prep = rt.block_on(print_export_prepare_impl(
        ctx.clone(), backend.clone(), doc_id, rev, None, None, None, None,
    )).unwrap();
    let opts = PdfExportOptions {
        range: Some(PdfExportRange::Pages { pages: "2-3".into() }),
        ..Default::default()
    };
    let prev = rt.block_on(print_export_preview_impl(
        None, ctx.clone(), backend.clone(), prep.export_id.clone(), Some(opts), None, None,
    )).unwrap();
    assert_eq!(prev.page_count, 2);
    assert!(PathBuf::from(&prev.preview_path).is_file());
    assert!(prev.preview_path.contains("pdf-export"));
    let thumbs = rt.block_on(print_export_thumbnails_impl(
        backend.clone(), prep.export_id.clone(), Some(2),
    )).unwrap();
    assert_eq!(thumbs.len(), 2);
    assert_eq!(thumbs[0].page, 1);
    assert_eq!(thumbs[1].page, 2);
    let png = std::fs::read(&thumbs[0].path).unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let missing = rt.block_on(print_export_thumbnails_impl(
        backend.clone(), "missing-export".to_string(), None,
    )).unwrap_err();
    assert_eq!(missing.code(), quire_core::ErrorCode::NotFound);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn error_details_shape_for_encrypted_and_range() {
    let e = AppError::unsupported_format_reason("x", "encrypted");
    let v = serde_json::to_value(&e).unwrap();
    assert_eq!(v["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(v["details"]["reason"], "encrypted");
    let _ = (AtomicBool::new(false).load(Ordering::SeqCst),);
}
