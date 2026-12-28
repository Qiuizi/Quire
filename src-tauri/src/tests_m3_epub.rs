//! M3-T4 Tauri 层验收：EPUB 2/3 打开/大纲/章节、FTS5 中文检索与 EpubAnchor、
//! 批注导出按章节分组、书库封面与 quire-asset 协议（净化 / 路径穿越 / 安全头）。

use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use quire_core::{ErrorCode, QuireLimits};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::commands_m2_outline;
use crate::commands_m2_search;
use crate::commands_m2_store;
use crate::commands_m3_epub;
use crate::commands_m3_library;
use crate::commands_v2::{self, OpenedDocument};
use crate::m2_state::M2Backend;
use crate::protocol::{self, AssetRequest};
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("构建 tokio runtime")
}

fn ctx() -> AppCtx {
    let mut limits = QuireLimits::default();
    limits.render_threads = 2;
    AppState::new(limits).ctx()
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-epub-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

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

fn sample_epub3() -> Vec<u8> {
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
<body><nav epub:type="toc"><ol>
  <li><a href="Text/ch1.xhtml">第一章 湖畔</a></li>
  <li><a href="Text/ch2.xhtml">第二章 山风</a></li>
</ol></nav></body></html>"#;
    // 第一章同时植入 XSS 样本，由协议层净化验证。
    let ch1 = r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>湖畔</title><link rel="stylesheet" href="../Styles/book.css"/></head>
<body><h1>第一章 湖畔</h1><p>清晨的湖面泛着微光，条件概率的笔记放在长椅上。</p>
<script>alert(1)</script>
<img src="https://evil.example/a.png" onerror="alert(1)" alt="外链"/>
<iframe src="https://evil.example/frame">frame</iframe>
<a href="javascript:void(0)">坏链接</a>
<p><img src="../Images/pic.png" alt="湖景"/></p></body></html>"#;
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

fn sample_epub2() -> Vec<u8> {
    let opf = r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>旧书两章</dc:title><dc:creator>匿名</dc:creator><dc:language>zh</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="c1"/><itemref idref="c2" linear="no"/></spine>
</package>"#;
    let ncx = r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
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

fn open_doc(ctx: &AppCtx, path: &str) -> OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-1".to_string(),
        ))
        .expect("打开 EPUB 失败")
}

fn asset_req(path: &str) -> AssetRequest {
    AssetRequest::new("GET", path, None, Some("http://tauri.localhost"), None)
}

fn call_asset(
    ctx: &AppCtx,
    library: Option<Arc<quire_store::LibraryDb>>,
    path: &str,
) -> protocol::AssetResponse {
    runtime().block_on(protocol::handle_asset_with_library(
        ctx.clone(),
        asset_req(path),
        library,
    ))
}

#[test]
fn epub3_end_to_end_open_outline_chapter_fts_annotations_cover_and_protocol() {
    let dir = temp_dir("e2e3");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());
    let path = write_file(&dir, "山湖漫步.epub", &sample_epub3());
    let opened = open_doc(&ctx, &path);
    assert_eq!(opened.kind, "epub");
    let opened_json = serde_json::to_value(&opened).unwrap();
    assert_eq!(opened_json["kind"], "epub");
    assert!(opened_json["meta"]["basic"].is_object());

    let rt = runtime();
    let id = rt
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(id.kind, "epub");

    let open = rt
        .block_on(commands_m3_epub::epub_open_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(open.doc_key, id.doc_key);
    assert_eq!(open.title, "山湖漫步");
    assert_eq!(open.authors, vec!["林野".to_string(), "苏青".to_string()]);
    assert_eq!(open.language.as_deref(), Some("zh-CN"));
    assert_eq!(open.epub_version, "3");
    assert!(open.warnings.is_empty());
    assert_eq!(open.spine.len(), 2);
    assert_eq!(open.spine[0].href, "Text/ch1.xhtml");
    assert_eq!(open.spine[0].title.as_deref(), Some("第一章 湖畔"));
    assert!(open.spine[0].linear);
    assert!(open.spine[0].url.contains(&format!("/epub/{}/{}/res/Text/ch1.xhtml", opened.doc_id, opened.rev)));
    let open_json = serde_json::to_value(&open).unwrap();
    assert_eq!(open_json["spine"][0]["spineIndex"], 0);
    assert_eq!(open_json["epubVersion"], "3");

    let outline = rt
        .block_on(commands_m2_outline::get_document_outline_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(outline.kind, "epub");
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[0].title, "第一章 湖畔");
    match &outline.items[0].locator {
        serde_json::Value::Object(map) => {
            assert_eq!(map["kind"], "epub");
            assert_eq!(map["spineIndex"], 0);
            assert_eq!(map["href"], "Text/ch1.xhtml");
        }
        other => panic!("unexpected outline locator {other:?}"),
    }

    let chapter = rt
        .block_on(commands_m3_epub::epub_read_chapter_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            0,
        ))
        .unwrap();
    assert_eq!(chapter.spine_index, 0);
    assert_eq!(chapter.href, "Text/ch1.xhtml");
    assert!(chapter.text.contains("条件概率的笔记放在长椅上"));
    assert!(!chapter.text.contains("alert(1)"));

    // FTS5 中文检索：等待后台队列完成，命中返回 EpubAnchor。
    assert!(m2.queue.wait_idle(Duration::from_secs(10)), "EPUB 索引应在 10s 内完成");
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "条件概率".into(),
            Some("fulltext".into()),
            None,
            "req-epub".into(),
        ))
        .unwrap();
    assert_eq!(res.index_state, "ready");
    let hit = res
        .fulltext
        .iter()
        .find(|h| h.doc_key == id.doc_key)
        .expect("应命中 EPUB 章节");
    assert_eq!(hit.kind, "epub");
    assert_eq!(hit.location_label, "第一章 湖畔");
    match hit.locator.as_ref().unwrap() {
        quire_store::Anchor::Epub {
            spine_index,
            href,
            char_start,
            char_end,
            ..
        } => {
            assert_eq!(*spine_index, 0);
            assert_eq!(href, "Text/ch1.xhtml");
            assert!(char_end.unwrap_or(0) > char_start.unwrap_or(0));
        }
        other => panic!("搜索 locator 应为 EpubAnchor: {other:?}"),
    }

    // 侧车批注：两条章节批注 + 导出按章节标题分组。
    for (spine, href, quote) in [
        (0, "Text/ch1.xhtml", "条件概率的笔记"),
        (1, "Text/ch2.xhtml", "山风穿过松林"),
    ] {
        rt.block_on(commands_m2_store::annotations_put_impl(
            m2.clone(),
            id.doc_key.clone(),
            serde_json::json!({
                "kind": "highlight",
                "color": "amber",
                "quote": quote,
                "note": "摘录",
                "anchor": {
                    "kind": "epub",
                    "spineIndex": spine,
                    "href": href,
                    "charStart": 0,
                    "charEnd": quote.chars().count() as u32
                }
            }),
        ))
        .unwrap();
    }
    let list = rt
        .block_on(commands_m2_store::annotations_list_impl(
            m2.clone(),
            id.doc_key.clone(),
        ))
        .unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|a| matches!(a.anchor, Some(quire_store::Anchor::Epub { .. }))));

    let target = dir.join("EPUB摘录.md");
    let exported = rt
        .block_on(commands_m2_store::annotations_export_markdown_impl(
            m2.clone(),
            id.doc_key.clone(),
            None,
            target.display().to_string(),
            None,
            None,
        ))
        .unwrap();
    assert_eq!(exported.annotation_count, 2);
    let md = std::fs::read_to_string(&target).unwrap();
    assert!(md.contains("## 第一章 湖畔"));
    assert!(md.contains("## 第二章 山风"));
    assert!(md.contains("条件概率的笔记"));
    assert!(md.contains("山风穿过松林"));

    // 书库预览：书名 / 作者 / 封面 quire-asset URL。
    let preview = rt
        .block_on(commands_m3_library::library_preview_impl(
            m2.clone(),
            id.doc_key.clone(),
            Some(12),
        ))
        .unwrap();
    assert_eq!(preview.title, "山湖漫步");
    assert_eq!(preview.authors, vec!["林野".to_string(), "苏青".to_string()]);
    assert_eq!(preview.language.as_deref(), Some("zh-CN"));
    let cover_url = preview.cover_url.expect("应有封面 URL");
    assert!(cover_url.contains(&format!("/epub/key/{}/cover", id.doc_key)));

    // 协议：章节净化 + 安全头；CSS / 图片 Content-Type；封面路由。
    let chapter_path = format!("/epub/{}/{}/res/Text/ch1.xhtml", opened.doc_id, opened.rev);
    let resp = call_asset(&ctx, None, &chapter_path);
    assert_eq!(resp.status, 200);
    assert_eq!(resp.get_header("Content-Type"), Some("application/xhtml+xml"));
    let csp = resp.get_header("Content-Security-Policy").expect("CSP header");
    assert!(csp.contains("script-src 'none'"));
    assert!(csp.contains("default-src 'none'"));
    assert_eq!(resp.get_header("X-Content-Type-Options"), Some("nosniff"));
    let body = String::from_utf8_lossy(&resp.body);
    assert!(body.contains("条件概率"));
    for forbidden in [
        "<script",
        "alert(1)",
        "onerror",
        "javascript:",
        "<iframe",
        "https://evil.example",
    ] {
        assert!(!body.contains(forbidden), "净化后章节不应包含 {forbidden}:\n{body}");
    }

    let css_path = format!("/epub/{}/{}/res/Styles/book.css", opened.doc_id, opened.rev);
    let css = call_asset(&ctx, None, &css_path);
    assert_eq!(css.status, 200);
    assert_eq!(css.get_header("Content-Type"), Some("text/css; charset=utf-8"));
    assert_eq!(css.get_header("X-Content-Type-Options"), Some("nosniff"));
    assert!(css.get_header("Content-Security-Policy").unwrap().contains("script-src 'none'"));

    let img_path = format!("/epub/{}/{}/res/Images/pic.png", opened.doc_id, opened.rev);
    let img = call_asset(&ctx, None, &img_path);
    assert_eq!(img.status, 200);
    assert_eq!(img.get_header("Content-Type"), Some("image/png"));
    assert_eq!(img.get_header("X-Content-Type-Options"), Some("nosniff"));

    // 封面 URL：真实走带书库上下文的协议入口。
    let cover_path = format!("/epub/key/{}/cover", id.doc_key);
    let cover = call_asset(&ctx, Some(m2.library.clone()), &cover_path);
    assert_eq!(cover.status, 200);
    assert_eq!(cover.get_header("Content-Type"), Some("image/png"));
    assert_eq!(cover.body, PNG_BYTES);
    assert_eq!(cover.get_header("X-Content-Type-Options"), Some("nosniff"));
    assert!(cover.get_header("Content-Security-Policy").unwrap().contains("script-src 'none'"));
}

#[test]
fn epub2_ncx_outline_and_open_work() {
    let dir = temp_dir("e2e2");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open(&dir.join("data")).unwrap());
    let path = write_file(&dir, "旧书.epub", &sample_epub2());
    let opened = open_doc(&ctx, &path);
    assert_eq!(opened.kind, "epub");
    let rt = runtime();
    let open = rt
        .block_on(commands_m3_epub::epub_open_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(open.epub_version, "2");
    assert_eq!(open.title, "旧书两章");
    assert_eq!(open.spine.len(), 2);
    assert_eq!(open.spine[0].title.as_deref(), Some("第一回 旧城"));
    assert_eq!(open.spine[1].title.as_deref(), Some("第二回 新雨"));
    assert!(!open.spine[1].linear);
    let outline = rt
        .block_on(commands_m2_outline::get_document_outline_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(outline.kind, "epub");
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[1].title, "第二回 新雨");
    let chapter = rt
        .block_on(commands_m3_epub::epub_read_chapter_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            1,
        ))
        .unwrap();
    assert!(chapter.text.contains("新雨落在青石板上"));
    let missing = rt
        .block_on(commands_m3_epub::epub_read_chapter_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            99,
        ))
        .unwrap_err();
    assert_eq!(missing.code(), ErrorCode::InvalidArgument);
}

#[test]
fn epub_protocol_rejects_path_traversal_with_403_and_denied_header() {
    let dir = temp_dir("traversal");
    let ctx = ctx();
    let path = write_file(&dir, "safe.epub", &sample_epub3());
    let opened = open_doc(&ctx, &path);
    let prefix = format!("/epub/{}/{}/res/", opened.doc_id, opened.rev);
    let whole_prefix = format!("/epub%2F{}%2F{}%2Fres%2F", opened.doc_id, opened.rev);
    let attacks = [
        format!("{prefix}../etc/passwd"),
        format!("{prefix}%2e%2e/secret"),
        format!("{prefix}%2e%2e%2fsecret"),
        format!("{prefix}a%5Cb"),
        format!("{prefix}%2Fabs"),
        format!("{prefix}/abs"),
        format!("{prefix}C:/win"),
        format!("{prefix}a%00b"),
        format!("{prefix}Text/../../secret"),
        format!("{whole_prefix}%2e%2e%2Fsecret"),
        format!("{whole_prefix}..%2Fetc%2Fpasswd"),
    ];
    for attack in attacks {
        let resp = call_asset(&ctx, None, &attack);
        assert_eq!(resp.status, 403, "路径穿越应返回 403：{attack}");
        let body = String::from_utf8_lossy(&resp.body);
        assert!(
            body.contains("EPUB_RESOURCE_DENIED"),
            "错误体应包含 EPUB_RESOURCE_DENIED：{attack} -> {body}"
        );
        assert_eq!(resp.get_header("X-Quire-Error"), Some("EPUB_RESOURCE_DENIED"));
        assert_eq!(resp.get_header("X-Content-Type-Options"), Some("nosniff"));
        assert!(resp
            .get_header("Content-Security-Policy")
            .unwrap()
            .contains("script-src 'none'"));
    }
    // 不存在的包内条目同样不得读取。
    let missing = call_asset(&ctx, None, &format!("{prefix}Text/not-exist.xhtml"));
    assert_eq!(missing.status, 403);
    assert!(String::from_utf8_lossy(&missing.body).contains("EPUB_RESOURCE_DENIED"));

    // 整条路径编码的合法请求仍可读取。
    let ok = call_asset(
        &ctx,
        None,
        &format!("{whole_prefix}Text%2Fch2.xhtml"),
    );
    assert_eq!(ok.status, 200);
    assert!(String::from_utf8_lossy(&ok.body).contains("山风穿过松林"));
}

#[test]
fn epub_drm_error_and_font_obfuscation_warning_via_command() {
    let dir = temp_dir("drm");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open(&dir.join("data")).unwrap());

    // 取出基础 EPUB 的条目，再追加 encryption.xml。
    let base = sample_epub3();
    let mut archive = zip::ZipArchive::new(Cursor::new(base)).unwrap();
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..archive.len() {
        let mut f = archive.by_index(i).unwrap();
        let mut data = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut data).unwrap();
        entries.push((f.name().to_string(), data));
    }

    let drm_xml = r#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
<CipherData><CipherReference URI="OEBPS/Text/ch1.xhtml"/></CipherData></EncryptedData></encryption>"#;
    let mut with_drm: Vec<(&str, &[u8])> = entries.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    with_drm.push(("META-INF/encryption.xml", drm_xml.as_bytes()));
    let drm_path = write_file(&dir, "加密.epub", &write_zip(&with_drm));
    let opened = open_doc(&ctx, &drm_path);
    let err = runtime()
        .block_on(commands_m3_epub::epub_open_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
    let payload = serde_json::to_value(err.to_payload()).unwrap();
    assert_eq!(payload["details"]["reason"], "drm");

    let font_xml = r#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
<CipherData><CipherReference URI="OEBPS/Fonts/a.ttf"/></CipherData></EncryptedData></encryption>"#;
    let mut with_font: Vec<(&str, &[u8])> = entries.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    with_font.push(("META-INF/encryption.xml", font_xml.as_bytes()));
    let font_path = write_file(&dir, "字体混淆.epub", &write_zip(&with_font));
    let opened = open_doc(&ctx, &font_path);
    let open = runtime()
        .block_on(commands_m3_epub::epub_open_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert!(open.warnings.iter().any(|w| w == "fontObfuscation"));
    assert_eq!(open.spine.len(), 2);
}