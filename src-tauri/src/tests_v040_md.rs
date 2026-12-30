//! V040-B13 验收：正文导出 Markdown 命令、图片模式、批注、取消、错误与 PDF。

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use quire_core::ErrorCode;

use crate::commands_v2;
use crate::commands_v40_md::{
    document_export_markdown_impl, ExportOptions, MarkdownExportResult,
};
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

fn ctx() -> AppCtx {
    AppState::new(quire_core::QuireLimits::default()).ctx()
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-v040-b13-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

fn open_doc(ctx: &AppCtx, path: &str) -> commands_v2::OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-md".to_string(),
        ))
        .expect("打开文档失败")
}

fn export(
    ctx: &AppCtx,
    m2: &Arc<M2Backend>,
    doc_id: u64,
    rev: u32,
    target: &Path,
    overwrite: bool,
    mode: Option<&str>,
    annotations: bool,
) -> Result<MarkdownExportResult, quire_core::AppError> {
    runtime().block_on(document_export_markdown_impl(
        ctx.clone(),
        m2.clone(),
        doc_id,
        rev,
        target.display().to_string(),
        ExportOptions {
            overwrite_existing: Some(overwrite),
            image_mode: mode.map(|s| s.to_string()),
            include_annotations: Some(annotations),
            request_id: None,
        },
        None,
        None,
    ))
}

fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn assemble_pdf(text: &str) -> Vec<u8> {
    let content = format!("BT /F1 18 Tf 10 40 Td ({text}) Tj ET");
    let stream = format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content);
    let objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
        stream,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, body));
    }
    let xref_at = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1));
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

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6];

#[test]
fn markdown_export_html_images_modes_overwrite_annotations_and_phases() {
    let dir = temp_dir("html");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    write_file(&dir, "img/a.png", PNG);
    let html = r##"<html><body><h1>导出标题</h1><p>第一段</p><p>第二段</p><p><img src="img/a.png" alt="示意图"/></p></body></html>"##;
    let html_path = write_file(&dir, "page.html", html.as_bytes());
    let opened = open_doc(&ctx, &html_path);

    let target = dir.join("out.md");
    let phases: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let phases_c = phases.clone();
    let progress = Arc::new(move |phase: &str, done: u32, total: u32| {
        phases_c.lock().unwrap().push(format!("{phase}:{done}/{total}"));
    });
    let res = runtime()
        .block_on(document_export_markdown_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            target.display().to_string(),
            ExportOptions {
                overwrite_existing: Some(false),
                image_mode: None,
                include_annotations: Some(false),
                request_id: Some("req-md".to_string()),
            },
            Some(progress),
            None,
        ))
        .unwrap();
    assert_eq!(res.image_count, 1);
    assert_eq!(res.annotation_count, 0);
    let assets = res.assets_dir.clone().expect("assets 模式应返回 assetsDir");
    assert!(Path::new(&assets).is_dir());
    let md = std::fs::read_to_string(&target).unwrap();
    assert!(md.contains("# 导出标题"));
    assert!(md.contains("out_assets/image1.png"), "md={md}");
    let phases = phases.lock().unwrap().clone();
    assert!(phases.iter().any(|p| p.starts_with("parse:")));
    assert!(phases.iter().any(|p| p.starts_with("convert:")));
    assert!(phases.iter().any(|p| p.starts_with("images:")));
    assert!(phases.iter().any(|p| p.starts_with("write:")));
    assert_eq!(std::fs::read(dir.join("out_assets").join("image1.png")).unwrap(), PNG);

    // 非覆盖 → TARGET_EXISTS
    let err = export(&ctx, &m2, opened.doc_id, opened.rev, &target, false, None, false).unwrap_err();
    assert_eq!(err.code(), ErrorCode::TargetExists);

    // embedded
    let target_emb = dir.join("emb.md");
    let res = export(&ctx, &m2, opened.doc_id, opened.rev, &target_emb, false, Some("embedded"), false).unwrap();
    assert_eq!(res.image_count, 1);
    assert!(res.assets_dir.is_none());
    let md_emb = std::fs::read_to_string(&target_emb).unwrap();
    assert!(md_emb.contains("data:image/png;base64,"), "md={md_emb}");
    assert!(!md_emb.contains("quire-image-export"));

    // none
    let target_none = dir.join("none.md");
    let res = export(&ctx, &m2, opened.doc_id, opened.rev, &target_none, false, Some("none"), false).unwrap();
    assert_eq!(res.image_count, 0);
    let md_none = std::fs::read_to_string(&target_none).unwrap();
    assert!(!md_none.contains("!["));
    assert!(md_none.contains("示意图"));

    // 非法 imageMode
    let err = export(&ctx, &m2, opened.doc_id, opened.rev, &dir.join("bad.md"), false, Some("huge"), false).unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);

    // 批注：登记书库 + 插入批注后附在对应段落
    let ident = runtime()
        .block_on(crate::commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    m2.library
        .with_conn(|conn| {
            let input = quire_store::annotations::AnnotationInput {
                id: None,
                kind: "note".to_string(),
                color: "amber".to_string(),
                quote: "第二段".to_string(),
                quote_prefix: None,
                quote_suffix: None,
                note: Some("我的批注".to_string()),
                anchor: None,
                anchor_state: None,
            };
            quire_store::annotations::put_annotation(
                conn,
                &ident.doc_key,
                &input,
                "2026-01-01T00:00:00.000Z",
            )?;
            Ok(())
        })
        .unwrap();
    let target_ann = dir.join("ann.md");
    let res = export(&ctx, &m2, opened.doc_id, opened.rev, &target_ann, true, Some("none"), true).unwrap();
    assert_eq!(res.annotation_count, 1);
    let md_ann = std::fs::read_to_string(&target_ann).unwrap();
    assert!(md_ann.contains("> **批注**：我的批注"), "md={md_ann}");
    assert!(md_ann.find("第二段").unwrap() < md_ann.find("我的批注").unwrap());

    // 取消：预先置位 → RENDER_CANCELLED 且不生成文件
    let flag = Arc::new(AtomicBool::new(true));
    let target_cancel = dir.join("cancel.md");
    let err = runtime()
        .block_on(document_export_markdown_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            target_cancel.display().to_string(),
            ExportOptions {
                overwrite_existing: Some(false),
                image_mode: None,
                include_annotations: Some(false),
                request_id: Some("req-cancel".to_string()),
            },
            None,
            Some(flag),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::RenderCancelled);
    assert!(!target_cancel.exists());
}

#[test]
fn markdown_export_other_formats_and_pdf() {
    let dir = temp_dir("formats");
    let m2 = Arc::new(M2Backend::open(&dir.join("data")).unwrap());
    let ctx = ctx();

    // Markdown + 本地图片
    let md_path = write_file(&dir, "note.md", "# 原样标题\n\n段落\n\n![图](pic.png)\n".as_bytes());
    write_file(&dir, "pic.png", PNG);
    let opened = open_doc(&ctx, &md_path);
    let target = dir.join("md_out.md");
    let res = export(&ctx, &m2, opened.doc_id, opened.rev, &target, false, None, false).unwrap();
    assert_eq!(res.image_count, 1);
    let out = std::fs::read_to_string(&target).unwrap();
    assert!(out.contains("# 原样标题"));
    assert!(out.contains("md_out_assets/image1.png"), "out={out}");

    // Text 原样复制
    let txt_path = write_file(&dir, "plain.txt", "第一行\n第二行".as_bytes());
    let opened = open_doc(&ctx, &txt_path);
    let txt_out = dir.join("txt_out.md");
    export(&ctx, &m2, opened.doc_id, opened.rev, &txt_out, false, None, false).unwrap();
    assert_eq!(std::fs::read_to_string(&txt_out).unwrap(), "第一行\n第二行");

    // Code 围栏
    let rs_path = write_file(&dir, "main.rs", b"fn main() {}");
    let opened = open_doc(&ctx, &rs_path);
    let rs_out = dir.join("rs_out.md");
    export(&ctx, &m2, opened.doc_id, opened.rev, &rs_out, false, None, false).unwrap();
    let out = std::fs::read_to_string(&rs_out).unwrap();
    assert!(out.starts_with("```rust\n"), "out={out}");
    assert!(out.contains("fn main() {}"));

    // CSV
    let csv_path = write_file(&dir, "t.csv", "a,b\n1,2\n".as_bytes());
    let opened = open_doc(&ctx, &csv_path);
    let csv_out = dir.join("csv_out.md");
    export(&ctx, &m2, opened.doc_id, opened.rev, &csv_out, false, None, false).unwrap();
    let out = std::fs::read_to_string(&csv_out).unwrap();
    assert!(out.contains("| a | b |"));
    assert!(out.contains("| 1 | 2 |"));

    // DOCX（最小包）
    let doc_xml = r#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>你好 DOCX</w:t></w:r></w:p></w:body></w:document>"#;
    let docx = zip_bytes(&[("word/document.xml", doc_xml.as_bytes())]);
    let docx_path = write_file(&dir, "a.docx", &docx);
    let opened = open_doc(&ctx, &docx_path);
    let docx_out = dir.join("docx_out.md");
    export(&ctx, &m2, opened.doc_id, opened.rev, &docx_out, false, None, false).unwrap();
    assert!(std::fs::read_to_string(&docx_out).unwrap().contains("你好 DOCX"));

    // XLSX（最小包）
    let ct = r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
    let root = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let wb = r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wbr = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let sheet = r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c><c r="B1"><v>7</v></c></row></sheetData></worksheet>"#;
    let xlsx = zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", root.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wbr.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ]);
    let xlsx_path = write_file(&dir, "a.xlsx", &xlsx);
    let opened = open_doc(&ctx, &xlsx_path);
    let xlsx_out = dir.join("xlsx_out.md");
    export(&ctx, &m2, opened.doc_id, opened.rev, &xlsx_out, false, None, false).unwrap();
    let out = std::fs::read_to_string(&xlsx_out).unwrap();
    assert!(out.contains("## S"));
    assert!(out.contains("| x | 7 |"));

    // PDF 尽力导出
    let pdf_path = write_file(&dir, "a.pdf", &assemble_pdf("Hello Quire"));
    let opened = open_doc(&ctx, &pdf_path);
    let pdf_out = dir.join("pdf_out.md");
    let res = export(&ctx, &m2, opened.doc_id, opened.rev, &pdf_out, false, None, false).unwrap();
    assert!(res.warnings.iter().any(|w| w == "pdfBestEffort"));
    let out = std::fs::read_to_string(&pdf_out).unwrap();
    assert!(out.contains("## 第 1 页"), "out={out}");
    assert!(out.contains("Hello Quire"), "out={out:?}");
}