//! V040-B13 golden 测试：各格式正文 → Markdown 转换。

use std::io::{Cursor, Write};

use quire_office_meta::limits::OfficeLimits;
use quire_office_meta::markdown_export::{
    convert_csv, convert_docx, convert_epub, convert_html, convert_pptx, convert_xlsx,
};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];

fn docx_bytes() -> Vec<u8> {
    let ct = r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>"#;
    let rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let doc_rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>"#;
    let styles = r#"<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>"#;
    let numbering = r#"<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>"#;
    let footnotes = r#"<?xml version="1.0"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="2"><w:p><w:r><w:t>脚注文本</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
    let doc = r##"<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>主标题</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>粗体</w:t></w:r><w:r><w:t> 与 </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>斜体</w:t></w:r><w:r><w:t> 与 </w:t></w:r><w:r><w:rPr><w:strike/></w:rPr><w:t>删除</w:t></w:r></w:p>
<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>链接</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> 带脚注</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>无序项</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>有序一</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>有序二</w:t></w:r></w:p>
<w:p><w:r><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
</w:body></w:document>"##;
    zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
        ("word/footnotes.xml", footnotes.as_bytes()),
        ("word/media/image1.png", PNG),
    ])
}

#[test]
fn golden_docx() {
    let conv = convert_docx(&docx_bytes(), &OfficeLimits::default()).unwrap();
    let md = &conv.markdown;
    assert!(md.contains("# 主标题"), "md={md}");
    assert!(md.contains("**粗体**"));
    assert!(md.contains("*斜体*"));
    assert!(md.contains("~~删除~~"));
    assert!(md.contains("[链接](https://example.com)"));
    assert!(md.contains("- 无序项"));
    assert!(md.contains("1. 有序一"));
    assert!(md.contains("2. 有序二"));
    assert!(md.contains("![ ](quire-image-export:0)") || md.contains("![](quire-image-export:0)") || md.contains("quire-image-export:0"));
    assert!(md.contains("| A | B |"));
    assert!(md.contains("| 1 | 2 |"));
    assert!(md.contains("[^2]"));
    assert!(md.contains("[^2]: 脚注文本"));
    assert_eq!(conv.images.len(), 1);
    assert_eq!(conv.images[0].bytes, PNG);
}

#[test]
fn golden_html() {
    let dir = tempfile::tempdir().unwrap();
    let img_dir = dir.path().join("img");
    std::fs::create_dir_all(&img_dir).unwrap();
    std::fs::write(img_dir.join("a.png"), PNG).unwrap();
    let html = r##"<html><head><title>x</title><style>p{color:red}</style></head><body>
<h1>标题</h1><p>一段 <strong>粗体</strong> 与 <a href="https://example.com">链接</a>。</p>
<ul><li>甲</li><li>乙<ul><li>乙一</li></ul></li></ul>
<ol><li>第一</li><li>第二</li></ol>
<pre><code class="language-rust">fn main() {}</code></pre>
<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
<p><img src="img/a.png" alt="图"/></p><script>alert(1)</script>
</body></html>"##;
    let path = dir.path().join("page.html");
    let conv = convert_html(html.as_bytes(), &OfficeLimits::default(), &path, 1, 1).unwrap();
    let md = &conv.markdown;
    assert!(md.contains("# 标题"), "md={md}");
    assert!(md.contains("**粗体**"));
    assert!(md.contains("[链接](https://example.com)"));
    assert!(md.contains("- 甲"));
    assert!(md.contains("  - 乙一"));
    assert!(md.contains("1. 第一"));
    assert!(md.contains("2. 第二"));
    assert!(md.contains("```rust\nfn main() {}\n```"));
    assert!(md.contains("| A | B |"));
    assert!(md.contains("| 1 | 2 |"));
    assert!(!md.contains("alert(1)"));
    assert_eq!(conv.images.len(), 1);
    assert!(md.contains("quire-image-export:0"));
}

#[test]
fn golden_epub() {
    let opf = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:t</dc:identifier><dc:title>书</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="img1" href="Images/pic.png" media-type="image/png"/></manifest><spine><itemref idref="ch1"/></spine></package>"#;
    let nav = r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="Text/ch1.xhtml">章</a></li></ol></nav></body></html>"#;
    let ch1 = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>章一</h1><p>正文</p><p><img src="../Images/pic.png" alt="图"/></p></body></html>"#;
    let bytes = zip_bytes(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#),
        ("OEBPS/content.opf", opf.as_bytes()),
        ("OEBPS/nav.xhtml", nav.as_bytes()),
        ("OEBPS/Text/ch1.xhtml", ch1.as_bytes()),
        ("OEBPS/Images/pic.png", PNG),
    ]);
    let conv = convert_epub(&bytes, &OfficeLimits::default()).unwrap();
    assert!(conv.markdown.contains("# 章一"), "md={}", conv.markdown);
    assert!(conv.markdown.contains("正文"));
    assert_eq!(conv.images.len(), 1);
    assert!(conv.markdown.contains("quire-image-export:0"));
}

#[test]
fn b13_epub_svg_image_and_docx_vml_alternatecontent_images() {
    // EPUB: SVG <image xlink:href> and an image inside a table cell must both export as image tokens.
    let opf = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:t</dc:identifier><dc:title>书</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="vec" href="Images/vec.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>"#;
    let nav = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="Text/ch1.xhtml">章</a></li></ol></nav></body></html>"#;
    let ch = r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><body><h1>图章</h1><p><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image xlink:href="../Images/vec.svg" width="10" height="10"/></svg></p><table><tr><td>单元格图</td><td><img src="../Images/vec.svg" alt="小图"/></td></tr></table></body></html>"#;
    let svg = br#"<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>"#;
    let epub = zip_bytes(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#),
        ("OEBPS/content.opf", opf.as_bytes()),
        ("OEBPS/nav.xhtml", nav.as_bytes()),
        ("OEBPS/Text/ch1.xhtml", ch.as_bytes()),
        ("OEBPS/Images/vec.svg", svg),
    ]);
    let conv = convert_epub(&epub, &OfficeLimits::default()).unwrap();
    assert!(conv.markdown.contains("图章"), "md={}", conv.markdown);
    assert_eq!(conv.images.len(), 2, "md={}", conv.markdown);
    assert!(conv.images.iter().all(|i| i.name.ends_with(".svg")), "images={:?}", conv.images.iter().map(|i| &i.name).collect::<Vec<_>>());
    assert!(!conv.images.is_empty());
    assert!(conv.markdown.matches("quire-image-export:").count() >= 2, "md={}", conv.markdown);

    // DOCX: VML pict imagedata, AlternateContent Choice drawing + Fallback pict (dedup to one), and table image.
    let ct = r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>"#;
    let rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let doc_rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>"#;
    let doc = r##"<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
<w:body>
<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格</w:t></w:r><w:r><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>"##;
    let docx = zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/media/image1.png", PNG),
    ]);
    let conv = convert_docx(&docx, &OfficeLimits::default()).unwrap();
    assert_eq!(conv.images.len(), 3, "md={} images={}", conv.markdown, conv.images.len());
    assert_eq!(conv.images.iter().filter(|i| i.bytes == PNG).count(), 3);
    assert!(conv.markdown.matches("quire-image-export:").count() >= 3, "md={}", conv.markdown);
    assert!(conv.markdown.contains("表格") || conv.markdown.contains("表格"), "table text preserved: {}", conv.markdown);
}

#[test]
fn golden_xlsx_csv_pptx() {
    // XLSX：内联字符串 + 数字
    let ct = r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
    let root = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let wb = r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="数据" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wb_rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let sheet = r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>名称</t></is></c><c r="B1"><v>42</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>a|b</t></is></c><c r="B2"><v>3.5</v></c></row></sheetData></worksheet>"#;
    let xlsx = zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", root.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wb_rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ]);
    let conv = convert_xlsx(&xlsx).unwrap();
    assert!(conv.markdown.contains("## 数据"), "md={}", conv.markdown);
    assert!(conv.markdown.contains("| 名称 | 42 |"));
    assert!(conv.markdown.contains("| a\\|b | 3.5 |"));

    let csv = "名称,备注\r\n\"含,逗号\",\"引\"\"号\"\r\n";
    let conv = convert_csv(csv.as_bytes(), b',').unwrap();
    assert!(conv.markdown.contains("| 名称 | 备注 |"), "md={}", conv.markdown);
    assert!(conv.markdown.contains("| 含,逗号 | 引\"号 |"));
    let tsv = convert_csv("a\tb\n1\t2\n".as_bytes(), b'\t').unwrap();
    assert!(tsv.markdown.contains("| a | b |"));
    assert!(tsv.markdown.contains("| 1 | 2 |"));

    let pres = r#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>"#;
    let pres_rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#;
    let slide = r#"<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>封面标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let pptx = zip_bytes(&[
        ("ppt/presentation.xml", pres.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", pres_rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide.as_bytes()),
    ]);
    let conv = convert_pptx(&pptx, &OfficeLimits::default()).unwrap();
    assert!(conv.markdown.contains("## 幻灯片 1"), "md={}", conv.markdown);
    assert!(conv.markdown.contains("封面标题"));
}