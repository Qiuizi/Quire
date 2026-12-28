//! M2-T3 Tauri 层验收：统一 `get_document_outline`（PDF / Markdown / TXT / Office），
//! Office 文本接入全文索引（中文两字命中 + Office 锚点）、文档内检索、重新锚定，以及只读不改原件。

use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use quire_core::QuireLimits;
use quire_office_meta::DocumentOutline;
use quire_store::Anchor;

use crate::commands_m2_outline;
use crate::commands_m2_search;
use crate::commands_m2_store;
use crate::commands_v2::{self, OpenedDocument};
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

fn ctx() -> AppCtx {
    let mut limits = QuireLimits::default();
    limits.render_threads = 2;
    AppState::new(limits).ctx()
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m2-outline-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

fn open_doc(ctx: &AppCtx, path: &str) -> OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-t3".to_string(),
        ))
        .unwrap()
}

fn resolve_doc(
    ctx: &AppCtx,
    m2: &Arc<M2Backend>,
    opened: &OpenedDocument,
) -> commands_m2_store::DocumentIdentity {
    runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap()
}

fn get_outline(ctx: &AppCtx, doc_id: u64, rev: u32) -> DocumentOutline {
    runtime()
        .block_on(commands_m2_outline::get_document_outline_impl(
            ctx.clone(),
            doc_id,
            rev,
        ))
        .unwrap()
}

fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut buf);
        for (name, data) in entries {
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zw.start_file(*name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }
    buf.into_inner()
}

/* ------------------------------ 样本构造 ------------------------------ */

const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/// 两段 DOCX：数字样式 ID「1」= 中文 Word 的标题 1 + 正文段落。
fn sample_docx(body: &str) -> Vec<u8> {
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="{W_NS}"><w:body>
<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 总览</w:t></w:r></w:p>
<w:p><w:r><w:t>{body}</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>
</w:styles>"#;
    build_zip(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ])
}

fn sample_pptx() -> Vec<u8> {
    let presentation = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
</p:presentation>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>"#;
    let slide1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Content"/><p:nvPr/></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>第一张幻灯片</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let slide2 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>产品发布</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>关键指标分析</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let slide2_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>"#;
    let notes = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:nvPr/></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>备注：讲清核心卖点</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#;
    build_zip(&[
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide1.as_bytes()),
        ("ppt/slides/slide2.xml", slide2.as_bytes()),
        ("ppt/slides/_rels/slide2.xml.rels", slide2_rels.as_bytes()),
        ("ppt/notesSlides/notesSlide1.xml", notes.as_bytes()),
    ])
}

fn sample_xlsx() -> Vec<u8> {
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;
    let workbook = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="销售表" sheetId="1" r:id="rId1"/>
<sheet name="隐藏表" sheetId="2" state="hidden" r:id="rId2"/>
<sheet name="绝密表" sheetId="3" state="veryHidden" r:id="rId3"/>
</sheets></workbook>"#;
    let wb_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>"#;
    let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>季度收入</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>差旅支出</t></is></c><c r="B2"><v>300</v></c></row>
</sheetData></worksheet>"#;
    let sheet2 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>隐藏数据</t></is></c></row></sheetData></worksheet>"#;
    let sheet3 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>绝密数据</t></is></c></row></sheetData></worksheet>"#;
    build_zip(&[
        ("[Content_Types].xml", content_types.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("xl/workbook.xml", workbook.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wb_rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet1.as_bytes()),
        ("xl/worksheets/sheet2.xml", sheet2.as_bytes()),
        ("xl/worksheets/sheet3.xml", sheet3.as_bytes()),
    ])
}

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

/// 两页 + 两级书签（Chapter 1 > Section 1.1，Chapter 2），与 tests_m1::outline_pdf 相同结构。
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

/* ------------------------------ 测试 ------------------------------ */

#[test]
fn pdf_markdown_txt_outline_matches_m1() {
    let dir = temp_dir("pdfmd");
    let ctx = ctx();

    // PDF：与 M1 get_pdf_outline 的标题、层级、页码一致。
    let pdf_path = write_file(&dir, "大纲.pdf", &outline_pdf());
    let opened = open_doc(&ctx, &pdf_path);
    assert_eq!(opened.kind, "pdf");
    let m1 = runtime()
        .block_on(commands_v2::get_pdf_outline_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    assert_eq!(outline.kind, "pdf");
    assert!(outline.slides.is_none() && outline.sheets.is_none());
    assert!(!outline.truncated);

    fn flatten_m1(items: &[quire_pdf::engine::OutlineItem], depth: u8, out: &mut Vec<(u8, String, Option<u32>)>) {
        for it in items {
            out.push((depth, it.title.clone(), it.page));
            flatten_m1(&it.children, depth + 1, out);
        }
    }
    fn flatten_m2(items: &[quire_office_meta::OutlineItem], out: &mut Vec<(u8, String, Option<u32>)>) {
        for it in items {
            let page = it.locator.get("page").and_then(|p| p.as_u64()).map(|p| p as u32);
            out.push((it.level, it.title.clone(), page));
            flatten_m2(&it.children, out);
        }
    }
    let mut m1_flat = Vec::new();
    flatten_m1(&m1.items, 1, &mut m1_flat);
    let mut m2_flat = Vec::new();
    flatten_m2(&outline.items, &mut m2_flat);
    assert_eq!(m1_flat.len(), 3);
    assert_eq!(m2_flat.len(), m1_flat.len());
    for ((lvl1, t1, p1), (lvl2, t2, p2)) in m1_flat.iter().zip(m2_flat.iter()) {
        assert_eq!(lvl1, lvl2, "层级一致");
        assert_eq!(t1, t2, "标题一致");
        // M1 page 0 基；M2 PDF 锚点 1 基。
        assert_eq!(p1.map(|p| p + 1), *p2, "页码一致（已换算 1 基）");
    }
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[0].title, "Chapter 1");
    assert_eq!(outline.items[0].children[0].title, "Section 1.1");
    assert_eq!(outline.items[0].children[0].level, 2);
    assert_eq!(outline.items[0].children[0].locator["kind"], "pdf");
    assert_eq!(outline.items[0].children[0].locator["page"], 2);
    assert_eq!(outline.items[1].title, "Chapter 2");

    // Markdown：与 M1 renderMarkdown 相同规则（跳过代码围栏、去掉行内标记）。
    let md = "# 第一章 概述\n\n正文段落。\n\n## 1.1 细节点\n\n### 三级 *强调* 标题\n\n```\n# 代码块里的井号不是标题\n```\n\n## 1.2 收尾\n";
    let md_path = write_file(&dir, "手册.md", md.as_bytes());
    let opened = open_doc(&ctx, &md_path);
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    assert_eq!(outline.kind, "markdown");
    assert!(outline.slides.is_none() && outline.sheets.is_none());
    assert_eq!(outline.items.len(), 1);
    let h1 = &outline.items[0];
    assert_eq!((h1.level, h1.title.as_str()), (1, "第一章 概述"));
    assert_eq!(h1.locator["kind"], "text");
    assert_eq!(h1.locator["lineStart"], 1);
    assert_eq!(h1.locator["charStart"], 0);
    assert_eq!(h1.children.len(), 2);
    assert_eq!(h1.children[0].title, "1.1 细节点");
    assert_eq!(h1.children[0].locator["lineStart"], 5);
    let h3 = &h1.children[0].children[0];
    assert_eq!((h3.level, h3.title.as_str()), (3, "三级 强调 标题"));
    assert_eq!(h3.locator["lineStart"], 7);
    assert_eq!(h1.children[1].title, "1.2 收尾");
    assert_eq!(h1.children[1].level, 2);

    // TXT：空 items，不报错。
    let txt_path = write_file(&dir, "纯文本.txt", "只有正文，没有标题。".as_bytes());
    let opened = open_doc(&ctx, &txt_path);
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    assert_eq!(outline.kind, "text");
    assert!(outline.items.is_empty());
    assert!(outline.slides.is_none() && outline.sheets.is_none());
    assert!(!outline.truncated);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn office_outline_json_is_camel_case_and_files_stay_unchanged() {
    let dir = temp_dir("office-outline");
    let ctx = ctx();

    // DOCX
    let docx_path = write_file(&dir, "总览.docx", &sample_docx("正文内容。"));
    let before = quire_store::fingerprint_hex(&std::fs::read(&docx_path).unwrap());
    let opened = open_doc(&ctx, &docx_path);
    assert_eq!(opened.kind, "docx");
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    let json = serde_json::to_value(&outline).unwrap();
    assert_eq!(json["kind"], "docx");
    assert_eq!(json["slides"], serde_json::Value::Null);
    assert_eq!(json["sheets"], serde_json::Value::Null);
    assert_eq!(json["truncated"], false);
    assert_eq!(json["items"][0]["level"], 1);
    assert_eq!(json["items"][0]["title"], "第一章 总览");
    assert_eq!(json["items"][0]["locator"]["kind"], "docx");
    assert_eq!(json["items"][0]["locator"]["part"], "word/document.xml");
    assert_eq!(json["items"][0]["locator"]["paragraphIndex"], 0);
    assert_eq!(json["items"][0]["locator"]["charEnd"], 6);
    let after = quire_store::fingerprint_hex(&std::fs::read(&docx_path).unwrap());
    assert_eq!(before, after, "读取 DOCX 前后样本 blake3 必须不变");

    // PPTX
    let pptx_path = write_file(&dir, "发布.pptx", &sample_pptx());
    let before = quire_store::fingerprint_hex(&std::fs::read(&pptx_path).unwrap());
    let opened = open_doc(&ctx, &pptx_path);
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    let json = serde_json::to_value(&outline).unwrap();
    assert_eq!(json["kind"], "pptx");
    assert_eq!(json["items"], serde_json::json!([]));
    assert_eq!(json["sheets"], serde_json::Value::Null);
    let slides = json["slides"].as_array().unwrap();
    assert_eq!(slides.len(), 2);
    assert_eq!(slides[0]["index"], 1);
    // sldIdLst 第一位是 rId2 → slide2.xml（文件名编号更大）。
    assert_eq!(slides[0]["title"], "产品发布");
    assert_eq!(slides[0]["notesPreview"], "备注：讲清核心卖点");
    assert_eq!(slides[1]["index"], 2);
    assert_eq!(slides[1]["title"], "第一张幻灯片");
    assert_eq!(slides[1]["notesPreview"], serde_json::Value::Null);
    let after = quire_store::fingerprint_hex(&std::fs::read(&pptx_path).unwrap());
    assert_eq!(before, after, "读取 PPTX 前后样本 blake3 必须不变");

    // XLSX
    let xlsx_path = write_file(&dir, "报表.xlsx", &sample_xlsx());
    let before = quire_store::fingerprint_hex(&std::fs::read(&xlsx_path).unwrap());
    let opened = open_doc(&ctx, &xlsx_path);
    let outline = get_outline(&ctx, opened.doc_id, opened.rev);
    let json = serde_json::to_value(&outline).unwrap();
    assert_eq!(json["kind"], "xlsx");
    assert_eq!(json["items"], serde_json::json!([]));
    assert_eq!(json["slides"], serde_json::Value::Null);
    let sheets = json["sheets"].as_array().unwrap();
    assert_eq!(sheets.len(), 3);
    assert_eq!(sheets[0]["index"], 0);
    assert_eq!(sheets[0]["name"], "销售表");
    assert_eq!(sheets[0]["rowCount"], 2);
    assert_eq!(sheets[0]["columnCount"], 2);
    assert_eq!(sheets[0]["frozen"]["rows"], 1);
    assert_eq!(sheets[0]["frozen"]["columns"], 1);
    assert_eq!(sheets[0]["hidden"], false);
    assert_eq!(sheets[1]["name"], "隐藏表");
    assert_eq!(sheets[1]["hidden"], true);
    assert_eq!(sheets[1]["frozen"]["rows"], 1);
    assert_eq!(sheets[1]["frozen"]["columns"], 0);
    assert_eq!(sheets[2]["name"], "绝密表");
    assert_eq!(sheets[2]["hidden"], true);
    assert_eq!(sheets[2]["frozen"]["rows"], 0);
    let after = quire_store::fingerprint_hex(&std::fs::read(&xlsx_path).unwrap());
    assert_eq!(before, after, "读取 XLSX 前后样本 blake3 必须不变");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn office_index_search_and_reanchor_use_office_anchors() {
    let dir = temp_dir("office-index");
    let ctx = ctx();
    let rt = runtime();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());

    let body = "本文讨论中文分词与检索，属于深度阅读。";
    let docx_path = write_file(&dir, "论文.docx", &sample_docx(body));
    let hash_before = quire_store::fingerprint_hex(&std::fs::read(&docx_path).unwrap());
    let opened = open_doc(&ctx, &docx_path);
    let id = resolve_doc(&ctx, &m2, &opened);
    assert_eq!(id.kind, "docx");
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));

    // 中文两字查询命中，locator 为 DOCX 锚点（正文段落 paragraphIndex=1）。
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "分词".into(),
            Some("fulltext".into()),
            None,
            "t3-1".into(),
        ))
        .unwrap();
    assert_eq!(res.fulltext.len(), 1, "中文两字查询应命中 Office 文档: {res:?}");
    let hit = &res.fulltext[0];
    assert_eq!(hit.doc_key, id.doc_key);
    assert_eq!(hit.kind, "docx");
    match hit.locator.as_ref() {
        Some(Anchor::Docx { part, paragraph_index, .. }) => {
            assert_eq!(part, "word/document.xml");
            assert_eq!(*paragraph_index, 1);
        }
        other => panic!("命中 locator 应为 DOCX 锚点，实际 {other:?}"),
    }

    // 文档内检索：命中位置细化到 charStart/charEnd。
    let doc_res = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "分词".into(),
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(doc_res.hits.len(), 1);
    assert!(!doc_res.hits[0].page_only);
    match doc_res.hits[0].locator.as_ref() {
        Some(Anchor::Docx { paragraph_index, char_start, char_end, .. }) => {
            assert_eq!(*paragraph_index, 1);
            // 「本文讨论中文分词与检索，属于深度阅读。」中「分词」位于 char 6..8。
            assert_eq!(*char_start, Some(6));
            assert_eq!(*char_end, Some(8));
        }
        other => panic!("文档内检索 locator 应为 DOCX 锚点，实际 {other:?}"),
    }
    let ratio = doc_res.hits[0].ratio;
    assert!(ratio > 0.0 && ratio < 1.0, "ratio 应落在 0..1");

    // 批注重新锚定：两份批注，改稿后一份仍可匹配 → reanchored，另一份被删 → orphaned。
    let doc_key = id.doc_key.clone();
    let put = |quote: &str, start: u32, end: u32| -> serde_json::Value {
        serde_json::json!({
            "kind": "highlight",
            "color": "amber",
            "quote": quote,
            "anchor": {
                "kind": "docx",
                "part": "word/document.xml",
                "paragraphIndex": 1,
                "charStart": start,
                "charEnd": end
            }
        })
    };
    let a_keep = rt
        .block_on(commands_m2_store::annotations_put_impl(
            m2.clone(),
            doc_key.clone(),
            put("深度阅读", 14, 18),
        ))
        .unwrap();
    let a_gone = rt
        .block_on(commands_m2_store::annotations_put_impl(
            m2.clone(),
            doc_key.clone(),
            put("中文分词", 4, 8),
        ))
        .unwrap();

    // 改稿：保留「深度阅读」，删去「中文分词」。
    std::fs::write(docx_path.as_str(), sample_docx("本文讨论中文切词与检索，属于深度阅读。")).unwrap();
    let reopened = open_doc(&ctx, &docx_path);
    let id2 = resolve_doc(&ctx, &m2, &reopened);
    assert_eq!(id2.doc_key, doc_key, "同一路径改稿后文档身份保持不变");
    assert_ne!(id2.fingerprint, id.fingerprint);

    let list = rt
        .block_on(commands_m2_store::annotations_list_impl(m2.clone(), doc_key.clone()))
        .unwrap();
    let keep = list.iter().find(|a| a.id == a_keep.id).unwrap();
    let gone = list.iter().find(|a| a.id == a_gone.id).unwrap();
    assert_eq!(keep.anchor_state, "reanchored", "仍存在的引文应重锚定成功");
    assert!(!keep.orphaned);
    assert_eq!(gone.anchor_state, "orphaned", "被删掉的引文应标记 orphaned");
    assert!(gone.orphaned);

    // 读取 / 检索 / 重锚全过程不改原样本。
    let hash_after = quire_store::fingerprint_hex(&std::fs::read(&docx_path).unwrap());
    assert_eq!(
        quire_store::fingerprint_hex(&sample_docx("本文讨论中文切词与检索，属于深度阅读。")),
        hash_after,
        "改稿后的样本内容未被任何命令写回或改动"
    );
    let _ = hash_before;
    let _ = std::fs::remove_dir_all(&dir);
}