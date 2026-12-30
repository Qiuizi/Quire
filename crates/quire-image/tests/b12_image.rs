//! V040-B12 图片格式/EXIF/GIF/SVG 净化验收测试。

use std::io::Cursor;

use image::codecs::gif::{GifEncoder, Repeat};
use image::codecs::jpeg::JpegEncoder;
use image::{Delay, DynamicImage, Frame, ImageEncoder, Rgba, RgbaImage};
use quire_image::{
    analyze, decode_oriented, display_bytes, gif_frame_count, gif_frame_png, raw_gif_bytes,
    raster_svg_png, sanitize_svg, thumb_png, ImageKind,
};

fn png_bytes(w: u32, h: u32, alpha: bool) -> Vec<u8> {
    let mut img = RgbaImage::new(w, h);
    for (x, y, p) in img.enumerate_pixels_mut() {
        *p = Rgba([(x * 40) as u8, (y * 60) as u8, 120, if alpha { 200 } else { 255 }]);
    }
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn jpeg_bytes_with_orientation(orientation: u8) -> Vec<u8> {
    // 2x1: left red, right blue
    let mut img = image::RgbImage::new(2, 1);
    img.put_pixel(0, 0, image::Rgb([255, 0, 0]));
    img.put_pixel(1, 0, image::Rgb([0, 0, 255]));
    let mut raw = Vec::new();
    let enc = JpegEncoder::new_with_quality(&mut raw, 100);
    enc.write_image(img.as_raw(), 2, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    if orientation == 1 {
        return raw;
    }
    // 构造 APP1 Exif 段（TIFF little-endian，IFD0 只有 Orientation 标签 0x0112）。
    let mut tiff = Vec::new();
    tiff.extend_from_slice(b"II");
    tiff.extend_from_slice(&42u16.to_le_bytes());
    tiff.extend_from_slice(&8u32.to_le_bytes());
    tiff.extend_from_slice(&1u16.to_le_bytes()); // IFD count
    tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // tag Orientation
    tiff.extend_from_slice(&3u16.to_le_bytes()); // SHORT
    tiff.extend_from_slice(&1u32.to_le_bytes()); // count 1
    tiff.extend_from_slice(&(orientation as u16).to_le_bytes());
    tiff.extend_from_slice(&[0u8, 0u8]); // value padding
    tiff.extend_from_slice(&0u32.to_le_bytes()); // next IFD
    let mut payload = Vec::new();
    payload.extend_from_slice(b"Exif\0\0");
    payload.extend_from_slice(&tiff);
    let mut app1 = Vec::new();
    app1.extend_from_slice(&[0xFF, 0xE1]);
    app1.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
    app1.extend_from_slice(&payload);
    let mut out = Vec::with_capacity(raw.len() + app1.len());
    out.extend_from_slice(&raw[..2]); // SOI
    out.extend_from_slice(&app1);
    out.extend_from_slice(&raw[2..]);
    out
}

fn animated_gif(frames: usize) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut enc = GifEncoder::new(&mut out);
        enc.set_repeat(Repeat::Infinite).unwrap();
        for i in 0..frames {
            let mut img = RgbaImage::new(4, 3);
            for p in img.pixels_mut() {
                *p = Rgba([if i % 2 == 0 { 255 } else { 0 }, 0, 120, 255]);
            }
            enc.encode_frame(Frame::from_parts(img, 0, 0, Delay::from_numer_denom_ms(100, 1)))
                .unwrap();
        }
    }
    out.into_inner()
}

/// 构造只有头部的超大尺寸 PNG（CRC32 正确），用于验证 IMAGE_TOO_LARGE。
fn oversized_png_header(width: u32, height: u32) -> Vec<u8> {
    fn write_png_chunk(out: &mut Vec<u8>, typ: &[u8; 4], data: &[u8]) {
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
        let mut chunk = Vec::new();
        chunk.extend_from_slice(typ);
        chunk.extend_from_slice(data);
        out.extend_from_slice(&chunk);
        out.extend_from_slice(&crc32(&chunk).to_be_bytes());
    }
    let mut out = Vec::new();
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8bit RGBA
    write_png_chunk(&mut out, b"IHDR", &ihdr);
    write_png_chunk(&mut out, b"IDAT", &[]);
    write_png_chunk(&mut out, b"IEND", &[]);
    out
}

#[test]
fn six_formats_analyze_and_render() {
    let dir = std::env::temp_dir().join(format!("quire-image-formats-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let png_path = dir.join("a.png");
    std::fs::write(&png_path, png_bytes(12, 8, true)).unwrap();
    let p = std::fs::read(&png_path).unwrap();
    let info = analyze(&p, Some("png")).unwrap();
    assert_eq!(info.format, ImageKind::Png);
    assert_eq!((info.width, info.height), (12, 8));
    assert!(info.has_alpha);
    assert_eq!(info.frame_count, 1);
    assert!(!info.animated);

    let jpg_path = dir.join("a.jpg");
    let mut jpg = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(RgbaImage::from_pixel(6, 4, Rgba([10, 20, 30, 255])))
        .write_to(&mut jpg, image::ImageFormat::Jpeg)
        .unwrap();
    std::fs::write(&jpg_path, jpg.get_ref()).unwrap();
    let info = analyze(jpg.get_ref(), Some("jpg")).unwrap();
    assert_eq!(info.format, ImageKind::Jpeg);
    assert_eq!((info.width, info.height), (6, 4));
    assert!(!info.has_alpha);

    let webp_path = dir.join("a.webp");
    let mut webp = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(RgbaImage::from_pixel(5, 3, Rgba([1, 2, 3, 255])))
        .write_to(&mut webp, image::ImageFormat::WebP)
        .unwrap();
    std::fs::write(&webp_path, webp.get_ref()).unwrap();
    let info = analyze(webp.get_ref(), Some("webp")).unwrap();
    assert_eq!(info.format, ImageKind::Webp);
    assert_eq!((info.width, info.height), (5, 3));

    let bmp_path = dir.join("a.bmp");
    let mut bmp = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(RgbaImage::from_pixel(7, 2, Rgba([9, 8, 7, 255])))
        .write_to(&mut bmp, image::ImageFormat::Bmp)
        .unwrap();
    std::fs::write(&bmp_path, bmp.get_ref()).unwrap();
    let info = analyze(bmp.get_ref(), Some("bmp")).unwrap();
    assert_eq!(info.format, ImageKind::Bmp);
    assert_eq!((info.width, info.height), (7, 2));

    let gif_path = dir.join("a.gif");
    let gif = animated_gif(3);
    std::fs::write(&gif_path, &gif).unwrap();
    let info = analyze(&gif, Some("gif")).unwrap();
    assert_eq!(info.format, ImageKind::Gif);
    assert_eq!(info.frame_count, 3);
    assert!(info.animated);
    assert_eq!(gif_frame_count(&gif).unwrap(), 3);

    let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#336699"/></svg>"##;
    let svg_path = dir.join("a.svg");
    std::fs::write(&svg_path, svg).unwrap();
    let info = analyze(svg, Some("svg")).unwrap();
    assert_eq!(info.format, ImageKind::Svg);
    assert_eq!((info.width, info.height), (120, 90));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn exif_orientations_1_to_8_are_applied() {
    for o in 1..=8u8 {
        let jpeg = jpeg_bytes_with_orientation(o);
        let info = analyze(&jpeg, Some("jpeg")).unwrap();
        assert_eq!(info.exif_orientation, o, "orientation {o} must be parsed");
        assert_eq!((info.raw_width, info.raw_height), (2, 1));
        let swapped = o >= 5;
        assert_eq!(
            (info.width, info.height),
            if swapped { (1, 2) } else { (2, 1) },
            "orientation {o} dimensions"
        );
        let img = decode_oriented(&jpeg, ImageKind::Jpeg).unwrap();
        assert_eq!(
            (img.width(), img.height()),
            if swapped { (1, 2) } else { (2, 1) },
            "decoded orientation {o} dimensions"
        );
    }
    // 方向 6（顺时针 90°）与 8（逆时针 90°）像素核对
    let img6 = decode_oriented(&jpeg_bytes_with_orientation(6), ImageKind::Jpeg).unwrap().to_rgba8();
    assert!(img6.get_pixel(0, 0)[0] > 200 && img6.get_pixel(0, 0)[2] < 80);
    assert!(img6.get_pixel(0, 1)[2] > 180 && img6.get_pixel(0, 1)[0] < 80);
    let img8 = decode_oriented(&jpeg_bytes_with_orientation(8), ImageKind::Jpeg).unwrap().to_rgba8();
    assert!(img8.get_pixel(0, 0)[2] > 180 && img8.get_pixel(0, 0)[0] < 80);
    assert!(img8.get_pixel(0, 1)[0] > 200 && img8.get_pixel(0, 1)[2] < 80);

    // 修正方向 6 的 JPEG display 输出 PNG；方向 1 保持原始 JPEG 字节
    let raw1 = jpeg_bytes_with_orientation(1);
    let (bytes1, ct1) = display_bytes(&raw1, Some("jpeg")).unwrap();
    assert_eq!(ct1, "image/jpeg");
    assert_eq!(bytes1, raw1);
    let raw6 = jpeg_bytes_with_orientation(6);
    let (bytes6, ct6) = display_bytes(&raw6, Some("jpeg")).unwrap();
    assert_eq!(ct6, "image/png");
    assert_eq!(&bytes6[..8], b"\x89PNG\r\n\x1a\n");
}

#[test]
fn gif_frames_and_raw_bytes() {
    let gif = animated_gif(3);
    let (raw, ct) = display_bytes(&gif, Some("gif")).unwrap();
    assert_eq!(ct, "image/gif");
    assert_eq!(raw, gif);
    assert_eq!(raw_gif_bytes(&gif).unwrap(), gif);
    for idx in 0..3 {
        let png = gif_frame_png(&gif, idx).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }
    let err = gif_frame_png(&gif, 3).unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);
    assert_eq!(
        raw_gif_bytes(&png_bytes(2, 2, false)).unwrap_err().code(),
        quire_core::ErrorCode::UnsupportedFormat
    );
}

#[test]
fn gif_over_2000_frames_warns_and_only_first_frame() {
    // 手工构造 2001 帧描述符（不需要有效 LZW 数据，仅验证帧数扫描与限制）。
    let mut gif = Vec::new();
    gif.extend_from_slice(b"GIF89a");
    gif.extend_from_slice(&[1, 0, 1, 0, 0x80, 0, 0]); // 1x1, 2 色全局表
    gif.extend_from_slice(&[0, 0, 0, 255, 255, 255]);
    for _ in 0..2001 {
        gif.push(0x2C);
        gif.extend_from_slice(&[0, 0, 0, 0, 1, 0, 1, 0, 0]); // descriptor
        gif.extend_from_slice(&[2, 2, 0x44, 0x01, 0]); // LZW min code + data sub-block
    }
    gif.push(0x3B);
    assert_eq!(gif_frame_count(&gif).unwrap(), 2001);
    let info = analyze(&gif, Some("gif")).unwrap();
    assert_eq!(info.frame_count, 1);
    assert!(!info.animated);
    assert!(info.warnings.iter().any(|w| w == "gifTooManyFrames"));
    let err = gif_frame_png(&gif, 1).unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);
}

#[test]
fn malicious_svg_is_sanitized_and_rasterized() {
    let evil = br##"<?xml version="1.0"?>
<!DOCTYPE svg SYSTEM "http://evil.example/evil.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100" onload="alert(1)">
  <script>alert(2)</script>
  <foreignObject width="50" height="50"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>
  <a xlink:href="javascript:alert(3)"><rect width="10" height="10" fill="red"/></a>
  <image href="https://evil.example/pixel.png" width="10" height="10"/>
  <image xlink:href="file:///C:/Windows/win.ini" width="10" height="10"/>
  <style>@import url(https://evil.example/a.css); rect{fill:blue}</style>
  <rect x="20" y="20" width="50" height="50" fill="url(https://evil.example/p.svg#a)"/>
  <circle cx="80" cy="50" r="20" fill="green" onclick="evil()"/>
</svg>"##;
    let sanitized = sanitize_svg(evil).unwrap();
    let out = sanitized.svg.to_ascii_lowercase();
    assert!(!out.contains("<script"));
    assert!(!out.contains("<foreignobject"));
    assert!(!out.contains("onload"));
    assert!(!out.contains("onclick"));
    assert!(!out.contains("javascript:"));
    assert!(!out.contains("evil.example"));
    assert!(!out.contains("file:///"));
    assert!(!out.contains("@import"));
    assert!(!out.contains("<!doctype"));
    assert!(sanitized.stripped_scripts >= 4);
    assert!(sanitized.blocked_external >= 3);
    assert!(out.contains("<svg"));
    assert!(out.contains("green"));

    let info = analyze(evil, Some("svg")).unwrap();
    assert_eq!(info.format, ImageKind::Svg);
    assert_eq!((info.width, info.height), (200, 100));
    assert!(info.stripped_scripts >= 4);
    assert!(info.blocked_external >= 3);

    let png = raster_svg_png(evil, 1.0).unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let decoded = image::load_from_memory(&png).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (200, 100));

    // 单边 10000 的 SVG：栅格输出被限制在 8192 以内
    let huge = br#"<svg xmlns="http://www.w3.org/2000/svg" width="10000" height="10000"><rect width="100" height="100" fill="black"/></svg>"#;
    let info = analyze(huge, Some("svg")).unwrap();
    assert!(info.needs_downsample);
    let png = raster_svg_png(huge, 2.0).unwrap();
    let decoded = image::load_from_memory(&png).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (8192, 8192));

    let thumb = thumb_png(evil, Some("svg"), 64).unwrap();
    let decoded = image::load_from_memory(&thumb).unwrap();
    assert!(decoded.width() <= 64 && decoded.height() <= 64);
}

#[test]
fn pixel_limit_returns_image_too_large() {
    let huge_png = oversized_png_header(20_000, 20_000);
    let err = analyze(&huge_png, Some("png")).unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::ImageTooLarge);
    assert_eq!(err.to_payload().details.unwrap()["width"], 20_000);
}

#[test]
fn corrupt_image_returns_parse_failed() {
    let err = analyze(b"not an image", Some("png")).unwrap_err();
    assert!(matches!(
        err.code(),
        quire_core::ErrorCode::ParseFailed | quire_core::ErrorCode::UnsupportedFormat
    ));
    let err2 = analyze(b"<svg xmlns=\"http://www.w3.org/2000/svg\"><rect></svg>", Some("svg")).unwrap_err();
    assert_eq!(err2.code(), quire_core::ErrorCode::ParseFailed);
}