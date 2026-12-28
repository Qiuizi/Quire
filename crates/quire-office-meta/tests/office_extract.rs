//! M2-T3 quire-office-meta 集成测试：用内存构造的最小 OOXML 样本验证抽取行为与安全上限。
//! 不落盘，不依赖任何外部样本文件。

use std::io::{Cursor, Write};

use quire_core::ErrorCode;
use quire_office_meta::{extract_office_text, extract_outline, extract_xlsx, OfficeLimits};

const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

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

fn docx_bytes(document_xml: &str, styles_xml: Option<&str>) -> Vec<u8> {
    let mut entries: Vec<(&str, &[u8])> = vec![("word/document.xml", document_xml.as_bytes())];
    if let Some(s) = styles_xml {
        entries.push(("word/styles.xml", s.as_bytes()));
    }
    build_zip(&entries)
}

const DOC_WITH_TABLE: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:pStyle w:val="100"/></w:pPr><w:r><w:t>第一章 总则</w:t></w:r></w:p>
<w:p><w:r><w:t>正文第一段。</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:pPr><w:pStyle w:val="200"/></w:pPr><w:r><w:t>1.1 表格内标题</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:pPr><w:pStyle w:val="300"/></w:pPr><w:r><w:t>1.1.1 三级标题</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="200"/></w:pPr><w:r><w:t>1.2 第二节</w:t></w:r></w:p>
<w:p><w:r><w:t>保留</w:t></w:r><w:del w:id="1" w:author="x"><w:r><w:delText>删除</w:delText></w:r></w:del><w:r><w:t>正文</w:t></w:r></w:p>
</w:body>
</w:document>"#;

const STYLES_CN_NUMERIC: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="100"><w:name w:val="heading 1"/></w:style>
<w:style w:type="paragraph" w:styleId="200"><w:name w:val="标题 2"/></w:style>
<w:style w:type="paragraph" w:styleId="300"><w:name w:val="heading 3"/></w:style>
</w:styles>"#;

#[test]
fn docx_numeric_style_ids_heading_tree_and_table_paragraph_index() {
    let bytes = docx_bytes(DOC_WITH_TABLE, Some(STYLES_CN_NUMERIC));
    let limits = OfficeLimits::default();
    let outline = extract_outline(&bytes, "docx", &limits).expect("docx outline");
    assert_eq!(outline.kind, "docx");
    assert!(!outline.truncated);
    assert!(outline.slides.is_none());
    assert!(outline.sheets.is_none());
    assert_eq!(outline.items.len(), 1);

    let h1 = &outline.items[0];
    assert_eq!(h1.level, 1);
    assert_eq!(h1.title, "第一章 总则");
    assert_eq!(h1.locator["kind"], "docx");
    assert_eq!(h1.locator["part"], "word/document.xml");
    assert_eq!(h1.locator["paragraphIndex"], 0);
    assert_eq!(h1.locator["charStart"], 0);
    assert_eq!(h1.locator["charEnd"], 6);

    // 表格内段落是第 3 个 w:p（0 基下标 2），且识别为二级标题。
    let h2_table = &h1.children[0];
    assert_eq!(h2_table.level, 2);
    assert_eq!(h2_table.title, "1.1 表格内标题");
    assert_eq!(h2_table.locator["paragraphIndex"], 2);
    assert_eq!(h2_table.children.len(), 1);
    assert_eq!(h2_table.children[0].level, 3);
    assert_eq!(h2_table.children[0].title, "1.1.1 三级标题");
    assert_eq!(h2_table.children[0].locator["paragraphIndex"], 3);

    let h2_second = &h1.children[1];
    assert_eq!(h2_second.title, "1.2 第二节");
    assert_eq!(h2_second.locator["paragraphIndex"], 4);
    assert!(h2_second.children.is_empty());

    // 纯文本流：按段落，w:del 中文本不计入。
    let units = extract_office_text(&bytes, "docx", &limits).unwrap();
    assert_eq!(units.len(), 6);
    assert_eq!(units[0].unit_index, 0);
    assert_eq!(units[0].body, "第一章 总则");
    assert_eq!(units[2].unit_index, 2);
    assert_eq!(units[2].body, "1.1 表格内标题");
    assert_eq!(units[2].locator["kind"], "docx");
    assert_eq!(units[2].locator["paragraphIndex"], 2);
    assert_eq!(units[5].body, "保留正文");
    assert_eq!(units[5].locator["paragraphIndex"], 5);
}

#[test]
fn docx_without_heading_styles_returns_empty_items() {
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="{W_NS}"><w:body>
<w:p><w:r><w:t>普通段落一</w:t></w:r></w:p>
<w:p><w:r><w:t>普通段落二</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let bytes = docx_bytes(&doc, None);
    let limits = OfficeLimits::default();
    let outline = extract_outline(&bytes, "DOCX", &limits).expect("outline");
    assert!(outline.items.is_empty());
    assert!(!outline.truncated);
    let units = extract_office_text(&bytes, "docx", &limits).unwrap();
    assert_eq!(units.len(), 2);
    assert_eq!(units[0].body, "普通段落一");
}

#[test]
fn docx_outline_lvl_in_ppr_and_based_on_chain_are_recognized() {
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="{W_NS}"><w:body>
<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>直接大纲级别</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="MyHead"/></w:pPr><w:r><w:t>继承自标题1</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="InheritName"/></w:pPr><w:r><w:t>继承中文样式名</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="DeepInherit"/></w:pPr><w:r><w:t>三级链继承</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let styles = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Base1"><w:name w:val="标题 1"/></w:style>
<w:style w:type="paragraph" w:styleId="MyHead"><w:basedOn w:val="Base1"/><w:name w:val="我的标题"/></w:style>
<w:style w:type="paragraph" w:styleId="BaseLvl"><w:outlineLvl w:val="2"/><w:name w:val="自定义级别"/></w:style>
<w:style w:type="paragraph" w:styleId="InheritName"><w:basedOn w:val="BaseLvl"/><w:name w:val="普通名"/></w:style>
<w:style w:type="paragraph" w:styleId="DeepInherit"><w:basedOn w:val="InheritName"/><w:name w:val="再继承"/></w:style>
</w:styles>"#;
    let bytes = docx_bytes(&doc, Some(styles));
    let outline = extract_outline(&bytes, "docx", &OfficeLimits::default()).unwrap();
    // 树：H2「直接大纲级别」→ H1「继承自标题1」→ H3「继承中文样式名」→ H3「三级链继承」
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[0].level, 2);
    assert_eq!(outline.items[0].title, "直接大纲级别");
    assert_eq!(outline.items[1].level, 1);
    assert_eq!(outline.items[1].title, "继承自标题1");
    // 同级的第 4 段与第 3 段平级，均挂到「继承自标题1」下。
    let h3 = &outline.items[1].children[0];
    assert_eq!(h3.level, 3);
    assert_eq!(h3.title, "继承中文样式名");
    assert!(h3.children.is_empty());
    let h3b = &outline.items[1].children[1];
    assert_eq!(h3b.level, 3);
    assert_eq!(h3b.title, "三级链继承");
}

#[test]
fn docx_missing_document_xml_is_parse_failed() {
    let bytes = build_zip(&[("word/styles.xml", b"<w:styles/>")]);
    let err = extract_outline(&bytes, "docx", &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::ParseFailed);
}

#[test]
fn corrupt_or_truncated_zip_is_parse_failed_without_panic() {
    let limits = OfficeLimits::default();
    let mut valid = docx_bytes(DOC_WITH_TABLE, Some(STYLES_CN_NUMERIC));
    valid.truncate(valid.len() / 2);
    let garbage = b"PK\x03\x04 not really a zip".to_vec();
    for bad in [valid, garbage, Vec::new()] {
        for kind in ["docx", "pptx", "xlsx"] {
            let err = extract_outline(&bad, kind, &limits).unwrap_err();
            assert_eq!(err.code(), ErrorCode::ParseFailed, "kind={kind}");
        }
    }
}

#[test]
fn malformed_xml_is_parse_failed() {
    let bad_doc = format!(
        r#"<w:document xmlns:w="{W_NS}"><w:body><w:p><w:r><w:t>一段</w:t></w:r></w:p></w:r></w:body></w:document>"#
    );
    let bytes = docx_bytes(&bad_doc, None);
    let err = extract_outline(&bytes, "docx", &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::ParseFailed);
}

#[test]
fn high_compression_ratio_zip_is_budget_exceeded() {
    // 4 MiB 重复字符的 document.xml 被 deflate 压到极小，压缩比远超默认上限 120。
    let mut doc = format!(
        r#"<w:document xmlns:w="{W_NS}"><w:body><w:p><w:r><w:t>"#
    );
    doc.push_str(&"a".repeat(4 * 1024 * 1024));
    doc.push_str("</w:t></w:r></w:p></w:body></w:document>");
    let bytes = build_zip(&[("word/document.xml", doc.as_bytes())]);
    assert!(bytes.len() < 4 * 1024 * 1024 / 50, "样本应具有高压缩比");
    let err = extract_outline(&bytes, "docx", &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);
}

#[test]
fn zip_entry_count_and_xml_depth_limits_are_budget_exceeded() {
    let bytes = docx_bytes(DOC_WITH_TABLE, Some(STYLES_CN_NUMERIC));
    let mut tiny_entries = OfficeLimits::default();
    tiny_entries.max_entries = 1;
    let err = extract_outline(&bytes, "docx", &tiny_entries).unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);

    let mut shallow = OfficeLimits::default();
    shallow.max_xml_depth = 3;
    let err = extract_outline(&bytes, "docx", &shallow).unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);
}

/* ------------------------------- PPTX ------------------------------- */

fn pptx_bytes() -> Vec<u8> {
    let presentation = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<p:sldIdLst>
<p:sldId id="257" r:id="rId2"/>
<p:sldId id="256" r:id="rId1"/>
</p:sldIdLst>
</p:presentation>"#;
    let pres_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>"#;
    // slide1.xml：无标题占位符，标题取第一段非空文本；第二个段落在第二个形状。
    let slide1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p/><a:p><a:r><a:t>第一段非空正文</a:t></a:r></a:p><a:p><a:r><a:t>第二段</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>"#;
    // slide2.xml：有 title 占位符；带备注。
    let slide2 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>真正的标题</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>要点一：需求分析</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>"#;
    let slide2_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>"#;
    let notes = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>备注要点：重点讲解</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:notes>"#;
    build_zip(&[
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", pres_rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide1.as_bytes()),
        ("ppt/slides/slide2.xml", slide2.as_bytes()),
        ("ppt/slides/_rels/slide2.xml.rels", slide2_rels.as_bytes()),
        ("ppt/notesSlides/notesSlide1.xml", notes.as_bytes()),
    ])
}

#[test]
fn pptx_order_follows_sld_id_lst_not_file_number_and_title_fallback() {
    let bytes = pptx_bytes();
    let limits = OfficeLimits::default();
    let outline = extract_outline(&bytes, "pptx", &limits).unwrap();
    assert_eq!(outline.kind, "pptx");
    assert!(outline.items.is_empty());
    let slides = outline.slides.expect("slides");
    assert_eq!(slides.len(), 2);

    // 第一张是 rId2 → slide2.xml（文件名编号更大）。
    assert_eq!(slides[0].index, 1);
    assert_eq!(slides[0].title, "真正的标题");
    assert_eq!(slides[0].notes_preview.as_deref(), Some("备注要点：重点讲解"));

    // 第二张是 rId1 → slide1.xml；无标题占位符，取第一段非空文本，空段落跳过。
    assert_eq!(slides[1].index, 2);
    assert_eq!(slides[1].title, "第一段非空正文");
    assert_eq!(slides[1].notes_preview, None);

    let units = extract_office_text(&bytes, "pptx", &limits).unwrap();
    assert_eq!(units.len(), 4);
    assert_eq!(units[0].body, "真正的标题");
    assert_eq!(units[0].locator["kind"], "pptx");
    assert_eq!(units[0].locator["slideIndex"], 1);
    assert_eq!(units[0].locator["paragraphIndex"], 0);
    assert_eq!(units[1].locator["slideIndex"], 1);
    assert_eq!(units[1].body, "要点一：需求分析");
    // slide1.xml 排在第二位：空前导段落占下标 0，第一段非空文本下标 1，第二段下标 2。
    assert_eq!(units[2].locator["slideIndex"], 2);
    assert_eq!(units[2].body, "第一段非空正文");
    assert_eq!(units[2].locator["paragraphIndex"], 1);
    assert_eq!(units[3].body, "第二段");
    assert_eq!(units[3].locator["paragraphIndex"], 2);
}

/* ------------------------------- XLSX ------------------------------- */

fn xlsx_bytes() -> Vec<u8> {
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
<sheet name="可见表" sheetId="1" r:id="rId1"/>
<sheet name="隐藏表" sheetId="2" state="hidden" r:id="rId2"/>
<sheet name="深度隐藏" sheetId="3" state="veryHidden" r:id="rId3"/>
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
<row r="1"><c r="A1" t="inlineStr"><is><t>项目</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>差旅费</t></is></c><c r="B2"><v>1234.5</v></c></row>
</sheetData></worksheet>"#;
    let sheet2 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>隐藏内容</t></is></c></row>
</sheetData></worksheet>"#;
    let sheet3 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>机密内容</t></is></c></row>
</sheetData></worksheet>"#;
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

#[test]
fn xlsx_hidden_veryhidden_and_frozen_panes() {
    let bytes = xlsx_bytes();
    let limits = OfficeLimits::default();
    let extract = extract_xlsx(&bytes, &limits).expect("xlsx extract");
    let outline = extract_outline(&bytes, "xlsx", &limits).unwrap();
    assert_eq!(outline.kind, "xlsx");
    assert!(outline.items.is_empty());
    assert!(outline.slides.is_none());
    let sheets = outline.sheets.expect("sheets");
    assert_eq!(sheets.len(), 3);

    assert_eq!(sheets[0].index, 0);
    assert_eq!(sheets[0].name, "可见表");
    assert!(!sheets[0].hidden);
    assert_eq!(sheets[0].frozen.rows, 1);
    assert_eq!(sheets[0].frozen.columns, 1);
    assert_eq!(sheets[0].row_count, 2);
    assert_eq!(sheets[0].column_count, 2);

    assert_eq!(sheets[1].index, 1);
    assert_eq!(sheets[1].name, "隐藏表");
    assert!(sheets[1].hidden, "state=hidden 应为 hidden=true");
    assert_eq!(sheets[1].frozen.rows, 1);
    assert_eq!(sheets[1].frozen.columns, 0);

    assert_eq!(sheets[2].index, 2);
    assert_eq!(sheets[2].name, "深度隐藏");
    assert!(sheets[2].hidden, "state=veryHidden 应为 hidden=true");
    assert_eq!(sheets[2].frozen.rows, 0);
    assert_eq!(sheets[2].frozen.columns, 0);

    // 纯文本流：逐表按行读取显示文本。
    assert_eq!(extract.units.len(), 4);
    assert_eq!(extract.units[0].body, "项目 | 金额");
    assert_eq!(extract.units[0].unit_kind, "sheet");
    assert_eq!(extract.units[0].unit_index, 0);
    assert_eq!(extract.units[0].locator["kind"], "xlsx");
    assert_eq!(extract.units[0].locator["sheetName"], "可见表");
    assert_eq!(extract.units[0].locator["sheetIndex"], 0);
    assert_eq!(extract.units[0].locator["range"], "A1:B1");
    assert_eq!(extract.units[1].body, "差旅费 | 1234.5");
    assert_eq!(extract.units[1].locator["range"], "A2:B2");
    assert_eq!(extract.units[2].body, "隐藏内容");
    assert_eq!(extract.units[3].body, "机密内容");
    assert!(!extract.truncated);
}

#[test]
fn xlsx_cell_cap_truncates_with_flag() {
    let bytes = xlsx_bytes();
    let mut limits = OfficeLimits::default();
    limits.max_cells = 2;
    let extract = extract_xlsx(&bytes, &limits).unwrap();
    assert!(extract.truncated);
    // 只允许 2 个非空单元格：第一行「项目 | 金额」刚好用满，后续不再产出。
    assert_eq!(extract.units.len(), 1);
    assert_eq!(extract.units[0].body, "项目 | 金额");
}

#[test]
fn unknown_kind_is_invalid_argument() {
    let err = extract_outline(b"x", "odt", &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
}