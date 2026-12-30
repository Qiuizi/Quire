//! v0.4.0 B12 验收：图片查看器命令、同目录浏览、协议与书库封面。

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use image::codecs::gif::{GifEncoder, Repeat};
use image::{Delay, DynamicImage, Frame, Rgba, RgbaImage};
use quire_core::{ErrorCode, QuireLimits};

use crate::commands_m2_store;
use crate::commands_m3_library;
use crate::commands_v2::{self, OpenedDocument};
use crate::commands_v40_image;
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
    let p = std::env::temp_dir().join(format!("quire-v040-b12-{tag}-{}", std::process::id()));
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
            "tab-image".to_string(),
        ))
        .expect("打开图片失败")
}

fn call_asset(
    ctx: &AppCtx,
    library: Option<Arc<quire_store::LibraryDb>>,
    path: &str,
) -> AssetResponse {
    let (req_path, req_query) = match path.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (path, None),
    };
    runtime().block_on(protocol::handle_asset_with_library(
        ctx.clone(),
        AssetRequest::new("GET", req_path, req_query, Some("http://tauri.localhost"), None),
        library,
    ))
}

fn png_bytes(w: u32, h: u32) -> Vec<u8> {
    let mut img = RgbaImage::new(w, h);
    for (x, y, p) in img.enumerate_pixels_mut() {
        *p = Rgba([(x * 20) as u8, (y * 30) as u8, 140, 255]);
    }
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn gif_bytes(frames: usize) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut enc = GifEncoder::new(&mut out);
        enc.set_repeat(Repeat::Infinite).unwrap();
        for i in 0..frames {
            let mut img = RgbaImage::new(6, 4);
            for p in img.pixels_mut() {
                *p = Rgba([if i == 0 { 255 } else { 0 }, 40, 200, 255]);
            }
            enc.encode_frame(Frame::from_parts(img, 0, 0, Delay::from_numer_denom_ms(80, 1)))
                .unwrap();
        }
    }
    out.into_inner()
}

fn oversized_png_header(width: u32, height: u32) -> Vec<u8> {
    fn chunk(out: &mut Vec<u8>, typ: &[u8; 4], data: &[u8]) {
        fn crc32(data: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFFu32;
            for &b in data {
                crc ^= u32::from(b);
                for _ in 0..8 {
                    let mask = (crc & 1).wrapping_neg();
                    crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
                }
            }
            !crc
        }
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut buf = Vec::new();
        buf.extend_from_slice(typ);
        buf.extend_from_slice(data);
        out.extend_from_slice(&buf);
        out.extend_from_slice(&crc32(&buf).to_be_bytes());
    }
    let mut out = Vec::new();
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &[]);
    chunk(&mut out, b"IEND", &[]);
    out
}

#[test]
fn image_info_protocol_and_limits() {
    let dir = temp_dir("e2e");
    let png = png_bytes(12, 8);
    let p_path = write_file(&dir, "photo.png", &png);
    let gif = gif_bytes(2);
    let g_path = write_file(&dir, "anim.gif", &gif);
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" onload="alert(1)">
<script>alert(2)</script>
<foreignObject width="20" height="20"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
<image href="https://evil.example/a.png" width="10" height="10"/>
<a href="javascript:alert(3)"><rect width="10" height="10" fill="red"/></a>
<style>@import url(https://evil.example/a.css);</style>
<rect x="10" y="10" width="60" height="40" fill="#336699"/>
</svg>"##;
    let s_path = write_file(&dir, "evil.svg", svg.as_bytes());
    let big_path = write_file(&dir, "big.png", &oversized_png_header(20_000, 20_000));
    let txt_path = write_file(&dir, "note.txt", b"hello");

    let m2 = Arc::new(M2Backend::open(&dir.join("appdata")).unwrap());
    let ctx = ctx();
    // 列表缓存走 AppState，非书库；此处保留 m2 供后续库接口复用
    assert!(m2.library.with_conn(|c| Ok(c.execute_batch("SELECT 1"))).is_ok());

    // 打开 PNG
    let opened = open_doc(&ctx, &p_path);
    assert_eq!(opened.kind, "image");
    let info = runtime()
        .block_on(commands_v40_image::image_info_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(serde_json::to_value(&info).unwrap()["format"], "png");
    assert_eq!((info.width, info.height, info.raw_width, info.raw_height), (12, 8, 12, 8));
    assert_eq!(info.exif_orientation, 1);
    assert!(!info.animated && info.frame_count == 1);
    assert!(info.display_url.ends_with(&format!("/image/{}/{}/display", opened.doc_id, opened.rev)));
    assert!(info.original_url.ends_with(&format!("/image/{}/{}/original", opened.doc_id, opened.rev)));
    assert!(info.thumb_url.ends_with(&format!("/image/{}/{}/thumb?size=256", opened.doc_id, opened.rev)));
    assert!(info.screen_url.is_none() && info.raw_url.is_none() && info.svg.is_none());

    // /display /original /screen /thumb
    let display = call_asset(&ctx, None, &format!("/image/{}/{}/display", opened.doc_id, opened.rev));
    assert_eq!(display.status, 200);
    assert_eq!(display.get_header("Content-Type"), Some("image/png"));
    assert_eq!(display.body, png);
    let original = call_asset(&ctx, None, &format!("/image/{}/{}/original", opened.doc_id, opened.rev));
    assert_eq!(original.status, 200);
    assert_eq!(original.body, png);
    let screen = call_asset(&ctx, None, &format!("/image/{}/{}/screen?maxEdge=16", opened.doc_id, opened.rev));
    assert_eq!(screen.status, 200);
    assert_eq!(screen.get_header("Content-Type"), Some("image/png"));
    let thumb = call_asset(&ctx, None, &format!("/image/{}/{}/thumb?size=16", opened.doc_id, opened.rev));
    assert_eq!(thumb.status, 200);
    let decoded = image::load_from_memory(&thumb.body).unwrap();
    assert!(decoded.width() <= 16 && decoded.height() <= 16);
    // 非 GIF 的 /raw 返回 422 UNSUPPORTED_FORMAT；非法参数返回 400
    let raw_bad = call_asset(&ctx, None, &format!("/image/{}/{}/raw", opened.doc_id, opened.rev));
    assert_eq!(raw_bad.status, 422);
    let raw_body: serde_json::Value = serde_json::from_slice(&raw_bad.body).unwrap();
    assert_eq!(raw_body["code"], "UNSUPPORTED_FORMAT");
    let bad_scale = call_asset(&ctx, None, &format!("/image/{}/{}/raster?scale=-1", opened.doc_id, opened.rev));
    assert_eq!(bad_scale.status, 400);

    // GIF
    let opened_gif = open_doc(&ctx, &g_path);
    let gif_info = runtime()
        .block_on(commands_v40_image::image_info_impl(ctx.clone(), opened_gif.doc_id, opened_gif.rev))
        .unwrap();
    assert_eq!(gif_info.format, quire_image::ImageKind::Gif);
    assert!(gif_info.animated);
    assert_eq!(gif_info.frame_count, 2);
    assert!(gif_info.raw_url.is_some());
    let raw = call_asset(&ctx, None, &format!("/image/{}/{}/raw", opened_gif.doc_id, opened_gif.rev));
    assert_eq!(raw.status, 200);
    assert_eq!(raw.get_header("Content-Type"), Some("image/gif"));
    assert_eq!(raw.body, gif);
    for idx in 0..2 {
        let frame = call_asset(&ctx, None, &format!("/image/{}/{}/frame/{}", opened_gif.doc_id, opened_gif.rev, idx));
        assert_eq!(frame.status, 200);
        assert_eq!(frame.get_header("Content-Type"), Some("image/png"));
        assert_eq!(&frame.body[..8], b"\x89PNG\r\n\x1a\n");
    }
    let frame_bad = call_asset(&ctx, None, &format!("/image/{}/{}/frame/9", opened_gif.doc_id, opened_gif.rev));
    assert_eq!(frame_bad.status, 400);

    // SVG 净化 + CSP + 栅格化
    let opened_svg = open_doc(&ctx, &s_path);
    let svg_info = runtime()
        .block_on(commands_v40_image::image_info_impl(ctx.clone(), opened_svg.doc_id, opened_svg.rev))
        .unwrap();
    let svg_meta = svg_info.svg.clone().expect("SVG 应返回 svg 字段");
    assert!(svg_meta.stripped_scripts >= 3);
    assert!(svg_meta.blocked_external >= 2);
    assert!(svg_meta.sanitized_url.ends_with("/svg"));
    assert!(svg_meta.raster_url.contains("/raster"));
    let svg_resp = call_asset(&ctx, None, &format!("/image/{}/{}/svg", opened_svg.doc_id, opened_svg.rev));
    assert_eq!(svg_resp.status, 200);
    assert_eq!(svg_resp.get_header("Content-Type"), Some("image/svg+xml"));
    assert!(svg_resp
        .get_header("Content-Security-Policy")
        .unwrap_or("")
        .contains("default-src 'none'"));
    assert_eq!(svg_resp.get_header("X-Content-Type-Options"), Some("nosniff"));
    let body = String::from_utf8(svg_resp.body).unwrap();
    let lower = body.to_ascii_lowercase();
    assert!(!lower.contains("<script"));
    assert!(!lower.contains("<foreignobject"));
    assert!(!lower.contains("onload"));
    assert!(!lower.contains("javascript:"));
    assert!(!lower.contains("evil.example"));
    assert!(!lower.contains("@import"));
    let raster = call_asset(&ctx, None, &format!("/image/{}/{}/raster?scale=2", opened_svg.doc_id, opened_svg.rev));
    assert_eq!(raster.status, 200);
    assert_eq!(raster.get_header("Content-Type"), Some("image/png"));
    assert_eq!(&raster.body[..8], b"\x89PNG\r\n\x1a\n");

    // 超过 2.5 亿像素 → IMAGE_TOO_LARGE
    let opened_big = open_doc(&ctx, &big_path);
    let err = runtime()
        .block_on(commands_v40_image::image_info_impl(ctx.clone(), opened_big.doc_id, opened_big.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::ImageTooLarge);
    let resp = call_asset(&ctx, None, &format!("/image/{}/{}/display", opened_big.doc_id, opened_big.rev));
    assert_eq!(resp.status, 422);
    let body: serde_json::Value = serde_json::from_slice(&resp.body).unwrap();
    assert_eq!(body["code"], "IMAGE_TOO_LARGE");

    // 非图片文档调用返回 UNSUPPORTED_FORMAT
    let opened_txt = open_doc(&ctx, &txt_path);
    let err = runtime()
        .block_on(commands_v40_image::image_info_impl(ctx.clone(), opened_txt.doc_id, opened_txt.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
}

#[test]
fn siblings_natural_sort_open_sibling_and_library_cover() {
    let dir = temp_dir("siblings");
    let png = png_bytes(8, 6);
    let img2 = write_file(&dir, "img2.png", &png);
    let img10 = write_file(&dir, "img10.png", &png);
    write_file(&dir, "IMG3.PNG", &png);
    write_file(&dir, "anim.gif", &gif_bytes(1));
    write_file(
        &dir,
        "pic.svg",
        br##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="blue"/></svg>"##,
    );
    write_file(&dir, "note.txt", b"ignored");
    let outside = write_file(&dir.join("other"), "outside.png", &png);

    let m2 = Arc::new(M2Backend::open(&dir.join("appdata")).unwrap());
    let ctx = ctx();
    let opened = open_doc(&ctx, &img2);
    assert_eq!(opened.kind, "image");

    let siblings = runtime()
        .block_on(commands_v40_image::image_list_siblings_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            None,
        ))
        .unwrap();
    assert_eq!(siblings.sort, "natural");
    let names: Vec<&str> = siblings.items.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(
        names,
        vec!["anim.gif", "img2.png", "IMG3.PNG", "img10.png", "pic.svg"],
        "自然排序应按数字数值比较且不区分大小写"
    );
    let current = siblings
        .items
        .get(siblings.current_index)
        .expect("currentIndex 有效");
    assert_eq!(current.name, "img2.png");
    assert!(siblings.warnings.is_empty());

    // name / mtime 排序可切换
    let by_name = runtime()
        .block_on(commands_v40_image::image_list_siblings_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            Some("name".to_string()),
        ))
        .unwrap();
    assert_eq!(by_name.sort, "name");
    assert_eq!(by_name.current_index, 2); // anim.gif, IMG3.PNG, img2.png, img10.png, pic.svg
    let by_mtime = runtime()
        .block_on(commands_v40_image::image_list_siblings_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            Some("mtime".to_string()),
        ))
        .unwrap();
    assert_eq!(by_mtime.sort, "mtime");
    assert_eq!(by_mtime.items.len(), 5);
    let err = runtime()
        .block_on(commands_v40_image::image_list_siblings_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            Some("size".to_string()),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);

    // 最近一次列表之外（其它目录）的路径不允许打开
    let err = runtime()
        .block_on(commands_v40_image::image_open_sibling_impl(
            ctx.clone(),
            m2.clone(),
            outside.clone(),
            "tab-image".to_string(),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
    assert_eq!(err.to_payload().details.unwrap()["reason"], "pathNotAllowed");

    // 列表中的 img10.png 可以打开并登记到书库（必须使用最近一次列表返回的 path）
    let listed_img10 = by_mtime
        .items
        .iter()
        .find(|i| i.name == "img10.png")
        .expect("列表应包含 img10.png")
        .path
        .clone();
    let opened10 = runtime()
        .block_on(commands_v40_image::image_open_sibling_impl(
            ctx.clone(),
            m2.clone(),
            listed_img10.clone(),
            "tab-image".to_string(),
        ))
        .unwrap();
    assert_eq!(opened10.kind, "image");
    let norm10 = quire_store::identity::normalize_path(&img10);
    let doc = m2
        .library
        .with_conn(|conn| quire_store::identity::find_by_path(conn, &norm10))
        .unwrap()
        .expect("打开同目录图片后应登记到书库");
    assert_eq!(doc.kind, "image");
    let preview = runtime()
        .block_on(commands_m3_library::library_preview_impl(
            m2.clone(),
            doc.doc_key.clone(),
            None,
        ))
        .unwrap();
    assert_eq!(preview.kind, "image");
    let cover = preview.cover_url.expect("图片 preview 应返回 coverUrl");
    assert!(cover.contains(&format!("/image/key/{}/thumb?size=256", doc.doc_key)));

    // book /image/key/{docKey}/thumb 协议可用
    let key_thumb = call_asset(
        &ctx,
        Some(m2.library.clone()),
        &format!("/image/key/{}/thumb?size=64", doc.doc_key),
    );
    assert_eq!(key_thumb.status, 200);
    assert_eq!(key_thumb.get_header("Content-Type"), Some("image/png"));
    assert_eq!(&key_thumb.body[..8], b"\x89PNG\r\n\x1a\n");

    // 登记当前图片后 library_list 可查到两张图片
    runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let docs = m2
        .library
        .with_conn(|conn| quire_store::identity::list_documents(conn))
        .unwrap();
    let image_docs = docs.iter().filter(|d| d.kind == "image").count();
    assert_eq!(image_docs, 2, "当前图与同目录打开的图都应登记为 image");

    // 胶片栏真实缩略图：同目录图片返回 96px PNG，允许列表之外拒绝
    let thumb = runtime()
        .block_on(commands_v40_image::image_sibling_thumb_impl(
            ctx.clone(),
            listed_img10.clone(),
        ))
        .expect("同目录图片应能生成缩略图");
    assert_eq!(&thumb[..8], b"\x89PNG\r\n\x1a\n");
    let denied = runtime()
        .block_on(commands_v40_image::image_sibling_thumb_impl(
            ctx.clone(),
            outside.clone(),
        ))
        .unwrap_err();
    assert_eq!(denied.code(), ErrorCode::InvalidArgument);
    assert_eq!(denied.to_payload().details.unwrap()["reason"], "pathNotAllowed");
}
#[test]
fn image_path_thumb_generates_library_thumbnail_without_doc_key() {
    let dir = temp_dir("path-thumb");
    let img = write_file(&dir, "sample.png", &png_bytes(320, 200));
    let bytes = runtime()
        .block_on(commands_v40_image::image_path_thumb_impl(img.clone(), Some(256)))
        .expect("本地图片路径应能生成缩略图");
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    let decoded = image::load_from_memory(&bytes).unwrap();
    assert!(decoded.width() <= 256 && decoded.height() <= 256);

    let text = write_file(&dir, "not-image.txt", b"hello");
    let unsupported = runtime()
        .block_on(commands_v40_image::image_path_thumb_impl(text, None))
        .unwrap_err();
    assert_eq!(unsupported.code(), ErrorCode::UnsupportedFormat);

    let missing = runtime()
        .block_on(commands_v40_image::image_path_thumb_impl(
            dir.join("missing.png").display().to_string(),
            None,
        ))
        .unwrap_err();
    assert_eq!(missing.code(), ErrorCode::NotFound);
}
