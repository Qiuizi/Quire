//! v0.4.0 B2 验收：HTML kind 贯通、html_preview_prepare、预览与资源协议边界。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_core::QuireLimits;

use crate::commands_m2_store;
use crate::commands_v2::{self, OpenedDocument};
use crate::commands_v40_html;
use crate::m2_state::M2Backend;
use crate::protocol::{self, AssetRequest, AssetResponse};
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
    let p = std::env::temp_dir().join(format!("quire-v040-b2-{tag}-{}", std::process::id()));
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

fn open_doc(ctx: &AppCtx, path: &str) -> OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-html".to_string(),
        ))
        .expect("打开文档失败")
}

fn call_asset(ctx: &AppCtx, path: &str) -> AssetResponse {
    runtime().block_on(protocol::handle_asset_with_library(
        ctx.clone(),
        AssetRequest::new("GET", path, None, Some("http://tauri.localhost"), None),
        None,
    ))
}

#[test]
fn html_kind_open_resolve_preview_and_protocol_bounds() {
    let dir = temp_dir("e2e");
    let site = dir.join("site");
    let data = dir.join("data");
    std::fs::create_dir_all(site.join("img")).unwrap();
    let png = b"\x89PNG\r\n\x1a\n-fake-png-bytes";
    let css = b"body { color: #111; }";
    write_file(&site, "img/a.png", png);
    write_file(&site, "img/../style.css", css);
    write_file(&dir, "outside.png", b"\x89PNG\r\n\x1a\n-outside");
    let html_path = write_file(
        &site,
        "page.html",
        r#"<!DOCTYPE html><html><head><title>测试页</title></head>
<body onload="alert(1)">
<img src="img/a.png"><img src="https://tracker.example/pixel.png">
<a href="javascript:alert(2)">x</a><script>alert(3)</script>
</body></html>"#
            .as_bytes(),
    );
    let htm_path = write_file(&site, "other.htm", b"<html><body><p>ok</p></body></html>");

    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();

    // open_document：.html / .htm 都返回 "html"
    let opened = open_doc(&ctx, &html_path);
    assert_eq!(opened.kind, "html");
    let opened_htm = open_doc(&ctx, &htm_path);
    assert_eq!(opened_htm.kind, "html");

    // document_resolve 后库中 kind 为 html
    let ident = runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(ident.kind, "html");
    let row = m2
        .library
        .with_conn(|conn| quire_store::identity::get_document(conn, &ident.doc_key))
        .unwrap();
    assert_eq!(row.kind, "html");

    // read_text_for_edit 对 HTML 返回 language = html
    let edit = runtime()
        .block_on(crate::commands_m2_edit::read_text_for_edit_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(edit.language.as_deref(), Some("html"));

    // html_preview_prepare
    let preview = runtime()
        .block_on(commands_v40_html::html_preview_prepare_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert!(preview.url.ends_with(&format!(
        "/html/{}/{}/preview",
        opened.doc_id, opened.rev
    )));
    assert_eq!(preview.encoding, "UTF-8");
    assert!(preview.stripped_scripts >= 2);
    assert!(preview
        .blocked_external
        .iter()
        .any(|u| u == "https://tracker.example/pixel.png"));
    assert_eq!(preview.title.as_deref(), Some("测试页"));
    let cache = commands_v40_html::html_preview_cache_path(&m2.app_data_dir, opened.doc_id, opened.rev);
    assert!(cache.exists());

    // 协议：预览带 CSP script-src 'none'，正文无 script / 事件属性 / 外链
    let resp = call_asset(
        &ctx,
        &format!("/html/{}/{}/preview", opened.doc_id, opened.rev),
    );
    assert_eq!(resp.status, 200);
    let csp = resp.get_header("Content-Security-Policy").unwrap_or("");
    assert!(csp.contains("script-src 'none'"));
    assert_eq!(resp.get_header("X-Content-Type-Options"), Some("nosniff"));
    let body = String::from_utf8(resp.body).unwrap();
    assert!(!body.contains("<script"));
    assert!(!body.contains("onload"));
    assert!(!body.contains("javascript:"));
    assert!(!body.contains("https://tracker.example"));
    assert!(body.contains(&format!(
        "/html/{}/{}/res/img/a.png",
        opened.doc_id, opened.rev
    )));

    // 目录内资源可访问
    let res = call_asset(
        &ctx,
        &format!("/html/{}/{}/res/img/a.png", opened.doc_id, opened.rev),
    );
    assert_eq!(res.status, 200);
    assert_eq!(res.get_header("Content-Type"), Some("image/png"));
    assert!(res.get_header("Content-Security-Policy").unwrap().contains("script-src 'none'"));
    assert_eq!(res.body, png.to_vec());
    let res_css = call_asset(
        &ctx,
        &format!("/html/{}/{}/res/style.css", opened.doc_id, opened.rev),
    );
    assert_eq!(res_css.status, 200);
    assert_eq!(res_css.body, css.to_vec());

    // 越界与非法类型一律 403
    let denied_paths = [
        format!("/html/{}/{}/res/../outside.png", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/%2e%2e/outside.png", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/..%2foutside.png", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/..%5coutside.png", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/C:/Windows/win.ini", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res//etc/passwd", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/\\\\server\\share\\x.png", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/page.html", opened.doc_id, opened.rev),
        format!("/html/{}/{}/res/img/a.png%00.txt", opened.doc_id, opened.rev),
    ];
    for p in &denied_paths {
        let r = call_asset(&ctx, p);
        assert_eq!(r.status, 403, "path should be denied: {p}");
        assert_eq!(r.get_header("X-Quire-Error"), Some("EPUB_RESOURCE_DENIED"));
    }

    // 符号链接越界（无权限创建时跳过）
    #[cfg(windows)]
    {
        let link = site.join("escape.png");
        let outside = dir.join("outside.png");
        if std::os::windows::fs::symlink_file(&outside, &link).is_ok() {
            let r = call_asset(
                &ctx,
                &format!("/html/{}/{}/res/escape.png", opened.doc_id, opened.rev),
            );
            assert_eq!(r.status, 403);
        }
    }

    // 非 HTML 文档调用 html_preview_prepare 返回 UNSUPPORTED_FORMAT
    let txt_path = write_file(&site, "note.txt", b"hello");
    let opened_txt = open_doc(&ctx, &txt_path);
    let err = runtime()
        .block_on(commands_v40_html::html_preview_prepare_impl(
            ctx.clone(),
            m2.clone(),
            opened_txt.doc_id,
            opened_txt.rev,
        ))
        .unwrap_err();
    assert_eq!(
        serde_json::to_value(err.to_payload()).unwrap()["code"],
        "UNSUPPORTED_FORMAT"
    );
}

#[test]
fn html_preview_decodes_gbk_html() {
    let dir = temp_dir("gbk");
    let data = dir.join("data");
    // "中文标题" 的 GBK 编码
    let mut bytes: Vec<u8> = Vec::new();
    bytes.extend_from_slice(b"<html><head><title>");
    bytes.extend_from_slice(&[0xD6, 0xD0, 0xCE, 0xC4, 0xB1, 0xEA, 0xCC, 0xE2]);
    bytes.extend_from_slice(b"</title></head><body>");
    bytes.extend_from_slice(&[0xC4, 0xE3, 0xBA, 0xC3]);
    bytes.extend_from_slice(b"</body></html>");
    let path = write_file(&dir, "gbk.html", &bytes);
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let opened = open_doc(&ctx, &path);
    assert_eq!(opened.kind, "html");
    let preview = runtime()
        .block_on(commands_v40_html::html_preview_prepare_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(preview.encoding, "GB18030");
    assert_eq!(preview.title.as_deref(), Some("中文标题"));
    let resp = call_asset(
        &ctx,
        &format!("/html/{}/{}/preview", opened.doc_id, opened.rev),
    );
    let body = String::from_utf8(resp.body).unwrap();
    assert!(body.contains("你好"));
}