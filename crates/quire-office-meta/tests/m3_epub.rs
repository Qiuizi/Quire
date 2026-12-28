use std::io::{Cursor, Write};

use quire_core::ErrorCode;
use quire_office_meta::epub::{
    build_open_result, content_type_for, epub_chapters_text, extract_epub_text, parse_epub,
    read_chapter_text, resolve_epub_rel, sanitize_epub_xhtml, validate_resource_path, EpubBook,
};
use quire_office_meta::limits::OfficeLimits;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn write_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const PNG_BYTES: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

fn container_xml(opf_path: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="{opf_path}" media-type="application/oebps-package+xml"/></rootfiles></container>"#
    )
}

fn epub3_bytes() -> Vec<u8> {
    let opf = r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:test:epub3</dc:identifier>
    <dc:title>山湖漫步</dc:title>
    <dc:creator>林野</dc:creator>
    <dc:creator>苏青</dc:creator>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="Images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="css" href="Styles/book.css" media-type="text/css"/>
    <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="img1" href="Images/pic.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>"#;
    let nav = r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
<nav epub:type="toc"><ol>
  <li><a href="Text/ch1.xhtml">第一章 湖畔</a></li>
  <li><a href="Text/ch2.xhtml">第二章 山风</a>
    <ol><li><a href="Text/ch2.xhtml#sec">山风小节</a></li></ol>
  </li>
</ol></nav>
</body></html>"#;
    let ch1 = r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>湖畔</title><link rel="stylesheet" href="../Styles/book.css"/></head>
<body><h1>第一章 湖畔</h1><p>清晨的湖面泛着微光，<strong>条件概率</strong>的笔记放在长椅上。</p><p><img src="../Images/pic.png" alt="湖景"/></p></body></html>"#;
    let ch2 = r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>山风</title></head>
<body><h1>第二章 山风</h1><p>山风穿过松林，带走了纸页上的尘埃。</p></body></html>"#;
    let css = "body { font-family: serif; }\np { margin: 1em 0; }\n";
    write_zip(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", container_xml("OEBPS/content.opf").as_bytes()),
        ("OEBPS/content.opf", opf.as_bytes()),
        ("OEBPS/nav.xhtml", nav.as_bytes()),
        ("OEBPS/Text/ch1.xhtml", ch1.as_bytes()),
        ("OEBPS/Text/ch2.xhtml", ch2.as_bytes()),
        ("OEBPS/Styles/book.css", css.as_bytes()),
        ("OEBPS/Images/cover.png", PNG_BYTES),
        ("OEBPS/Images/pic.png", PNG_BYTES),
    ])
}

fn epub2_bytes() -> Vec<u8> {
    let opf = r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>旧书两章</dc:title>
    <dc:creator>匿名</dc:creator>
    <dc:language>zh</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="c1"/>
    <itemref idref="c2" linear="no"/>
  </spine>
</package>"#;
    let ncx = r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<navMap>
  <navPoint id="p1" playOrder="1"><navLabel><text>第一回 旧城</text></navLabel><content src="text/one.xhtml"/></navPoint>
  <navPoint id="p2" playOrder="2"><navLabel><text>第二回 新雨</text></navLabel><content src="text/two.xhtml"/></navPoint>
</navMap></ncx>"#;
    let one = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第一回</h1><p>旧城的巷子里飘着桂花香。</p></body></html>"#;
    let two = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第二回</h1><p>新雨落在青石板上。</p></body></html>"#;
    write_zip(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", container_xml("content.opf").as_bytes()),
        ("content.opf", opf.as_bytes()),
        ("toc.ncx", ncx.as_bytes()),
        ("text/one.xhtml", one.as_bytes()),
        ("text/two.xhtml", two.as_bytes()),
        ("images/cover.jpg", &[0xFF, 0xD8, 0xFF, 0xD9]),
    ])
}

#[test]
fn epub3_nav_cover_spine_and_chapter_text() {
    let bytes = epub3_bytes();
    let limits = OfficeLimits::default();
    let book: EpubBook = parse_epub(&bytes, &limits).unwrap();
    assert_eq!(book.epub_version, "3");
    assert_eq!(book.title, "山湖漫步");
    assert_eq!(book.authors, vec!["林野".to_string(), "苏青".to_string()]);
    assert_eq!(book.language.as_deref(), Some("zh-CN"));
    assert_eq!(book.opf_dir, "OEBPS");
    assert_eq!(book.cover_href.as_deref(), Some("Images/cover.png"));
    assert_eq!(book.cover_media_type.as_deref(), Some("image/png"));
    assert_eq!(book.spine.len(), 2);
    assert_eq!(book.spine[0].href, "Text/ch1.xhtml");
    assert_eq!(book.spine[0].title.as_deref(), Some("第一章 湖畔"));
    assert_eq!(book.spine[1].title.as_deref(), Some("第二章 山风"));
    assert_eq!(book.nav.len(), 2);
    assert_eq!(book.nav[1].children.len(), 1);
    assert_eq!(book.nav[1].children[0].spine_index, Some(1));

    let open = build_open_result(&book, "key-epub3", 7, 3, "fallback");
    assert_eq!(open.title, "山湖漫步");
    assert_eq!(open.spine.len(), 2);
    assert!(open.spine[0].url.contains("/epub/7/3/res/Text/ch1.xhtml"));
    assert_eq!(open.spine[0].spine_index, 0);

    let ch = read_chapter_text(&bytes, &book, 0, &limits).unwrap();
    assert_eq!(ch.spine_index, 0);
    assert_eq!(ch.href, "Text/ch1.xhtml");
    assert!(ch.text.contains("第一章 湖畔"));
    assert!(ch.text.contains("清晨的湖面泛着微光"));
    assert!(ch.text.contains("条件概率"));
    assert!(!ch.text.contains("山风穿过松林"));
    assert!(!ch.text.contains("styles"));
    let chapters = epub_chapters_text(&bytes, &limits).unwrap();
    assert_eq!(chapters.len(), 2);
    assert!(chapters[1].3.contains("山风穿过松林"));
    assert_eq!(content_type_for("Styles/book.css", None), "text/css; charset=utf-8");
    assert_eq!(content_type_for("Images/pic.png", None), "image/png");
    assert_eq!(content_type_for("a.bin", Some("font/woff2")), "font/woff2");
    assert_eq!(
        content_type_for("Text/ch1.xhtml", Some("application/xhtml+xml")),
        "application/xhtml+xml"
    );
}

#[test]
fn epub2_ncx_titles_cover_and_linear_flag() {
    let bytes = epub2_bytes();
    let limits = OfficeLimits::default();
    let book = parse_epub(&bytes, &limits).unwrap();
    assert_eq!(book.epub_version, "2");
    assert_eq!(book.title, "旧书两章");
    assert_eq!(book.authors, vec!["匿名".to_string()]);
    assert_eq!(book.cover_href.as_deref(), Some("images/cover.jpg"));
    assert_eq!(book.cover_media_type.as_deref(), Some("image/jpeg"));
    assert_eq!(book.spine[0].title.as_deref(), Some("第一回 旧城"));
    assert!(book.spine[0].linear);
    assert!(!book.spine[1].linear);
    assert_eq!(book.spine[1].title.as_deref(), Some("第二回 新雨"));
    let ch = read_chapter_text(&bytes, &book, 1, &limits).unwrap();
    assert!(ch.text.contains("新雨落在青石板上"));
}

#[test]
fn epub_without_toc_falls_back_to_flat_spine() {
    let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>无目录</dc:title></metadata>
<manifest>
  <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
  <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="a"/><itemref idref="b"/></spine>
</package>"#;
    let html = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><p>正文测试</p></body></html>"#;
    let bytes = write_zip(&[
        ("META-INF/container.xml", container_xml("book.opf").as_bytes()),
        ("book.opf", opf.as_bytes()),
        ("a.xhtml", html.as_bytes()),
        ("b.xhtml", html.as_bytes()),
    ]);
    let book = parse_epub(&bytes, &OfficeLimits::default()).unwrap();
    assert_eq!(book.spine.len(), 2);
    assert_eq!(book.nav.len(), 2);
    assert_eq!(book.spine[0].title.as_deref(), Some("第 1 章"));
    assert_eq!(book.spine[1].title.as_deref(), Some("第 2 章"));
    assert_eq!(book.nav[1].spine_index, Some(1));
    let ch = read_chapter_text(&bytes, &book, 0, &OfficeLimits::default()).unwrap();
    assert_eq!(ch.text, "正文测试");
}

#[test]
fn drm_content_encryption_is_rejected_and_font_obfuscation_warns() {
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let base = epub3_bytes();
    // 取出基础 EPUB 的条目再追加 encryption.xml：直接基于字节构造新 zip 的辅助函数。
    let mut archive = zip::ZipArchive::new(Cursor::new(base)).unwrap();
    for i in 0..archive.len() {
        let mut f = archive.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut data = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut data).unwrap();
        entries.push((name, data));
    }

    let drm_xml = r#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
<CipherData><CipherReference URI="OEBPS/Text/ch1.xhtml"/></CipherData></EncryptedData></encryption>"#;
    let mut with_drm: Vec<(&str, &[u8])> = entries
        .iter()
        .map(|(n, d)| (n.as_str(), d.as_slice()))
        .collect();
    with_drm.push(("META-INF/encryption.xml", drm_xml.as_bytes()));
    let drm_bytes = write_zip(&with_drm);
    let err = parse_epub(&drm_bytes, &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
    let payload = serde_json::to_value(err.to_payload()).unwrap();
    assert_eq!(payload["details"]["reason"], "drm");

    let font_xml = r#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
<CipherData><CipherReference URI="OEBPS/Fonts/a.ttf"/></CipherData></EncryptedData></encryption>"#;
    let mut with_font: Vec<(&str, &[u8])> = entries
        .iter()
        .map(|(n, d)| (n.as_str(), d.as_slice()))
        .collect();
    with_font.push(("META-INF/encryption.xml", font_xml.as_bytes()));
    let font_bytes = write_zip(&with_font);
    let book = parse_epub(&font_bytes, &OfficeLimits::default()).unwrap();
    assert!(book.warnings.iter().any(|w| w == "fontObfuscation"));
    assert_eq!(book.spine.len(), 2);
}

#[test]
fn xss_sanitizer_strips_scripts_events_iframes_and_external_urls() {
    let limits = OfficeLimits::default();
    let evil = r#"<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head>
<style>@import url("https://evil.example/style.css"); p { background: url(https://evil.example/bg.png); }</style>
</head><body>
<h1 onclick="alert(1)">标题</h1>
<script>alert(1)</script>
<iframe src="https://evil.example/embed">framed</iframe>
<object data="x.swf"><param name="a" value="b"/></object>
<embed src="x.swf"/>
<form action="https://evil.example/post"><input name="x"/></form>
<img src="https://evil.example/a.png" onerror="alert(1)" alt="外链"/>
<img src="../Images/pic.png" alt="本地"/>
<a href="javascript:void(0)">坏链接</a>
<a href="vbscript:msgbox(1)">坏链接2</a>
<a href="data:text/html,<script>alert(1)</script>">坏链接3</a>
<a href="Text/ch2.xhtml">好链接</a>
<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:a xlink:href="https://evil.example/x">x</svg:a></svg:svg>
<p style="color: red">正文保留</p>
</body></html>"#;
    let out = sanitize_epub_xhtml(evil.as_bytes(), &limits).unwrap();
    let s = String::from_utf8_lossy(&out);
    for forbidden in [
        "<script",
        "alert(1)",
        "<iframe",
        "<object",
        "<embed",
        "<form",
        "onclick",
        "onerror",
        "javascript:",
        "vbscript:",
        "data:text/html",
        "https://evil.example",
        "@import",
        "expression(",
    ] {
        assert!(!s.contains(forbidden), "不应包含 {forbidden}:\n{s}");
    }
    assert!(s.contains("标题"));
    assert!(s.contains("../Images/pic.png"));
    assert!(s.contains("Text/ch2.xhtml"));
    assert!(s.contains("正文保留"));
    assert!(s.contains("style=\"color: red\""));
    let text = extract_epub_text(&out, &limits).unwrap();
    assert!(text.contains("标题"));
    assert!(text.contains("正文保留"));
    assert!(!text.contains("alert(1)"));
    assert!(!text.contains("framed"));
}

#[test]
fn resource_path_traversal_and_resolution_are_strict() {
    for bad in [
        "../etc/passwd",
        "%2e%2e/secret",
        "a\\b",
        "/abs",
        "C:/win",
        "C%3A/win",
        "a%00b",
        "%2Fabs",
        "a/../b",
        "%2E%2E/secret",
        "",
        "bad%2",
    ] {
        let res = validate_resource_path(bad);
        assert!(res.is_err(), "应拒绝路径 {bad}");
        assert_eq!(
            res.unwrap_err().code(),
            ErrorCode::EpubResourceDenied,
            "错误码应为 EPUB_RESOURCE_DENIED ({bad})"
        );
    }
    assert_eq!(
        validate_resource_path("Text/ch1.xhtml").unwrap(),
        "Text/ch1.xhtml"
    );
    assert_eq!(
        validate_resource_path("Images/%E5%B1%B1%E6%B9%96.png").unwrap(),
        "Images/山湖.png"
    );
    assert_eq!(
        resolve_epub_rel("", "Text/../Images/a.png").unwrap(),
        "Images/a.png"
    );
    assert!(resolve_epub_rel("", "../outside.png").is_none());
    assert!(resolve_epub_rel("", "https://evil.example/a.png").is_none());
}