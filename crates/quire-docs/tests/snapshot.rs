//! Q03 回归：同一路径重新打开必须得到新快照；旧快照、旧渲染不串版本。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use quire_core::DocumentKind;
use quire_docs::DocumentStore;
use quire_pdf::PdfError;

static SEQ: AtomicU32 = AtomicU32::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!(
            "quire-docs-test-{tag}-{}-{n}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// 生成一份多页 PDF：每页写一行文字，可指定页面尺寸（用于横竖混排）。
fn make_pdf(pages: &[(&str, f32, f32)]) -> Vec<u8> {
    let n = pages.len();
    let mut objects: Vec<String> = Vec::new();
    // 1 catalog, 2 pages, 3 font, 之后每页一个 Page + 一个 Contents（4,5 / 6,7 ...）
    objects.push("<< /Type /Catalog /Pages 2 0 R >>".into());
    let kids: Vec<String> = (0..n).map(|i| format!("{} 0 R", 4 + i * 2)).collect();
    objects.push(format!(
        "<< /Type /Pages /Kids [{}] /Count {n} >>",
        kids.join(" ")
    ));
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
    for (i, (text, w, h)) in pages.iter().enumerate() {
        let content_id = 5 + i * 2;
        let content = format!("BT /F1 24 Tf 20 40 Td ({text}) Tj ET");
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Contents {content_id} 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            content
        ));
    }

    let mut pdf = String::from("%PDF-1.4\n");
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

fn pdf_a() -> Vec<u8> {
    make_pdf(&[("VERSION A", 300.0, 200.0)])
}

fn pdf_b() -> Vec<u8> {
    make_pdf(&[
        ("VERSION B", 300.0, 200.0),
        ("SECOND PAGE", 300.0, 200.0),
        ("THIRD PAGE", 300.0, 200.0),
    ])
}

/// 与 pdf_a 等长，但正文换成另一版本（同大小同页数改文）。
fn pdf_a_same_size_changed() -> Vec<u8> {
    make_pdf(&[("VERSION Z", 300.0, 200.0)])
}

#[test]
fn reopen_same_path_returns_a_brand_new_snapshot() {
    let dir = TempDir::new("reopen");
    let memo = dir.path().join("memo.pdf");
    let a = pdf_a();
    let b = pdf_b();
    assert_ne!(a.len(), b.len());
    fs::write(&memo, &a).unwrap();

    let store = DocumentStore::new();
    let s1 = store.open_path(&memo).unwrap();
    assert_eq!(s1.info.kind, DocumentKind::Pdf);
    assert_eq!(s1.info.pages, Some(1));
    assert_eq!(s1.info.size, a.len() as u64);
    let id1 = s1.id;

    // 保留进程（同一个 store），把同路径文件换成 3 页 B 版，再显式打开。
    fs::write(&memo, &b).unwrap();
    let s2 = store.open_path(&memo).unwrap();
    assert_ne!(s2.id, id1, "每次显式打开必须分配新的快照 id");
    assert_eq!(s2.info.pages, Some(3), "B 版是 3 页");
    assert_eq!(s2.info.size, b.len() as u64, "大小必须来自 B 版");
    assert_eq!(&*s2.bytes, &b, "新快照的字节必须是 B 版");

    // 旧快照仍是 A 版（不可变）：页数、字节、位图都还是 A。
    let old = store.get(id1).unwrap();
    assert_eq!(old.info.pages, Some(1));
    assert_eq!(old.info.size, a.len() as u64);
    assert_eq!(&*old.bytes, &a);
    let png_old = old.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap();
    let png_a_fresh = quire_pdf::render_page_png(&a, 0, 1.0).unwrap();
    assert_eq!(png_old, png_a_fresh, "旧快照的第 1 页位图仍是 A 版");
    let png_new = s2.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap();
    assert_ne!(png_new, png_old, "新快照的第 1 页位图必须是 B 版");
    assert!(png_new.starts_with(b"\x89PNG"));

    // 旧快照只有 1 页，不能拿新快照去渲染第 3 页。
    assert!(matches!(
        old.pdf.as_ref().unwrap().render_page(2, 1.0),
        Err(PdfError::PageOutOfRange { page: 2, total: 1 })
    ));
    assert!(s2.pdf.as_ref().unwrap().render_page_png(2, 1.0).is_ok());
}

#[test]
fn same_size_same_page_count_content_change_is_detected() {
    let dir = TempDir::new("same-size");
    let memo = dir.path().join("memo.pdf");
    let a = pdf_a();
    let a2 = pdf_a_same_size_changed();
    assert_eq!(a.len(), a2.len(), "测试前提：两份 PDF 字节长度相同");
    assert_ne!(a, a2);
    fs::write(&memo, &a).unwrap();

    let store = DocumentStore::new();
    let s1 = store.open_path(&memo).unwrap();
    fs::write(&memo, &a2).unwrap();
    let s2 = store.open_path(&memo).unwrap();

    assert_ne!(s1.id, s2.id, "大小相同、页数相同也必须建立新快照");
    assert_eq!(s1.info.size, s2.info.size);
    assert_eq!(s1.info.pages, s2.info.pages);
    assert_ne!(s1.bytes, s2.bytes);
    let png1 = s1.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap();
    let png2 = s2.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap();
    assert_ne!(png1, png2, "同大小改文后位图必须变化，不能复用旧缓存");
}

#[test]
fn rapid_a_b_a_keeps_every_version_isolated() {
    let dir = TempDir::new("aba");
    let memo = dir.path().join("memo.pdf");
    let a = pdf_a();
    let b = pdf_b();
    let store = DocumentStore::new();

    fs::write(&memo, &a).unwrap();
    let s1 = store.open_path(&memo).unwrap();
    fs::write(&memo, &b).unwrap();
    let s2 = store.open_path(&memo).unwrap();
    fs::write(&memo, &a).unwrap();
    let s3 = store.open_path(&memo).unwrap();

    assert_eq!(store.ids(), vec![s1.id, s2.id, s3.id]);
    assert!(!(s1.id == s2.id || s2.id == s3.id || s1.id == s3.id));
    // A → B → A：第三次打开的字节/位图与第一次一致，但仍是独立快照。
    assert_eq!(s1.bytes, s3.bytes);
    assert_eq!(s1.info.pages, s3.info.pages);
    assert_eq!(
        s1.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap(),
        s3.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap()
    );
    // 中间那次 B 版仍是 3 页，不受后续 A 版影响。
    assert_eq!(s2.info.pages, Some(3));
    assert_ne!(
        s2.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap(),
        s1.pdf.as_ref().unwrap().render_page_png(0, 1.0).unwrap()
    );
}

#[test]
fn eviction_drops_oldest_and_release_frees_snapshot() {
    let dir = TempDir::new("evict");
    let store = DocumentStore::with_capacity(2);
    let mut ids = Vec::new();
    for i in 0..3 {
        let p = dir.path().join(format!("doc-{i}.pdf"));
        fs::write(&p, pdf_a()).unwrap();
        ids.push(store.open_path(&p).unwrap().id);
    }
    assert_eq!(store.len(), 2);
    assert!(store.get(ids[0]).is_none(), "超过容量时淘汰最早打开的快照");
    assert!(store.get(ids[1]).is_some());
    assert!(store.get(ids[2]).is_some());

    assert!(store.release(ids[1]));
    assert!(!store.release(ids[1]));
    assert!(store.get(ids[1]).is_none());
    assert_eq!(store.len(), 1);
}

#[test]
fn page_sizes_describe_mixed_landscape_and_portrait_pages() {
    let dir = TempDir::new("sizes");
    let p = dir.path().join("mixed.pdf");
    fs::write(&p, make_pdf(&[("W", 420.0, 240.0), ("P", 240.0, 420.0)])).unwrap();
    let store = DocumentStore::new();
    let s = store.open_path(&p).unwrap();
    assert_eq!(s.info.pages, Some(2));
    let sizes = s.page_sizes.clone().unwrap();
    assert_eq!(sizes.len(), 2);
    assert!((sizes[0].width - 420.0).abs() < 0.01 && (sizes[0].height - 240.0).abs() < 0.01);
    assert!((sizes[1].width - 240.0).abs() < 0.01 && (sizes[1].height - 420.0).abs() < 0.01);
    let opened = s.opened();
    assert_eq!(opened.doc_id, s.id);
    assert_eq!(opened.info.pages, Some(2));
    assert_eq!(opened.page_sizes.unwrap().len(), 2);
}

#[test]
fn missing_and_non_file_paths_return_readable_errors() {
    let dir = TempDir::new("errors");
    let store = DocumentStore::new();
    let missing = store.open_path(dir.path().join("moved.pdf")).unwrap_err();
    assert!(matches!(missing, quire_docs::OpenError::NotFound(_)));
    assert!(missing.to_string().contains("找不到这个文件"));

    let not_file = store.open_path(dir.path()).unwrap_err();
    assert!(matches!(not_file, quire_docs::OpenError::NotAFile(_)));

    let broken = dir.path().join("broken.pdf");
    fs::write(&broken, b"not a pdf").unwrap();
    let err = store.open_path(&broken).unwrap_err();
    assert!(matches!(err, quire_docs::OpenError::Pdf(_)));
    assert!(err.to_string().contains("不是有效的 PDF"));
}

#[test]
fn text_documents_keep_snapshot_bytes_and_kind() {    let dir = TempDir::new("text");
    let md = dir.path().join("笔记.md");
    let content = "# 标题\n\n中文正文".as_bytes().to_vec();
    fs::write(&md, &content).unwrap();
    let store = DocumentStore::new();
    let s = store.open_path(&md).unwrap();
    assert_eq!(s.info.kind, DocumentKind::Markdown, "md 文件的快照类型应为稳定 id md");
    assert_eq!(s.info.size, content.len() as u64);
    assert!(s.pdf.is_none());
    assert_eq!(&*s.bytes, &content);

    // 同路径改写后重新打开 → 新快照读到新文本。
    let content2 = "# 新标题\n\n已被替换".as_bytes().to_vec();
    fs::write(&md, &content2).unwrap();
    let s2 = store.open_path(&md).unwrap();
    assert_ne!(s.id, s2.id);
    assert_eq!(&*s2.bytes, &content2);
    assert_eq!(&*store.get(s.id).unwrap().bytes, &content);
}

#[test]
fn fingerprint_is_stable_16_hex_and_serialized_for_all_kinds() {
    let dir = TempDir::new("fingerprint");
    let md = dir.path().join("笔记.md");
    let content = "# 标题\n\n中文正文".as_bytes().to_vec();
    fs::write(&md, &content).unwrap();

    let store = DocumentStore::new();
    let s1 = store.open_path(&md).unwrap();

    let fp = s1.info.fingerprint.as_ref().expect("快照必须带指纹");
    assert!(
        fp.len() == 16 && fp.bytes().all(|b| b.is_ascii_hexdigit()),
        "指纹应为 16 位小写 hex，实际 {fp}"
    );

    // 同一份字节重新打开 → 指纹一致。
    let s1b = store.open_path(&md).unwrap();
    assert_eq!(s1b.info.fingerprint, s1.info.fingerprint);

    // 字节变了 → 指纹必须不同。
    let changed = "# 新标题\n\n已被替换".as_bytes().to_vec();
    fs::write(&md, &changed).unwrap();
    let s2 = store.open_path(&md).unwrap();
    assert_ne!(s2.info.fingerprint, s1.info.fingerprint);

    // OpenedDocument 序列化后带 fingerprint 字段。
    let opened = s1.opened();
    let v = serde_json::to_value(&opened).unwrap();
    assert_eq!(v["fingerprint"], serde_json::Value::String(fp.clone()));
}