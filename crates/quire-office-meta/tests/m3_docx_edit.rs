//! M3-T3 DOCX 局部节点改写集成测试（程序化样本、压缩字节透传、复杂节点守卫、原子性与草稿）。

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;

use quire_core::ErrorCode;
use quire_office_meta::docx::extract_docx;
use quire_office_meta::docx_edit::package::{build_package, validate_package};
use quire_office_meta::docx_edit::{
    parse_blocks, text_hash, DocxEditStore, DocxPatch, DocxSaveResult,
};
use quire_office_meta::OfficeLimits;
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math""#;

fn sample_document_xml() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document {NS}><w:body>
<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Title</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cell B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"/></w:drawing></w:r><w:r><w:t>Img</w:t></w:r></w:p>
<w:p><w:r><w:t>Bye</w:t></w:r></w:p>
<w:p><w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t> plain</w:t></w:r></w:p>
</w:body></w:document>"#
    )
}

fn styles_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
</w:styles>"#
}

fn settings_xml(track: bool) -> String {
    if track {
        r#"<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:trackRevisions/></w:settings>"#.to_string()
    } else {
        r#"<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_string()
    }
}

fn rels_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#
}

fn base_entries(doc_xml: &str, track: bool) -> Vec<(String, Vec<u8>)> {
    vec![
        (
            "[Content_Types].xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>"#.to_vec(),
        ),
        ("word/document.xml".into(), doc_xml.as_bytes().to_vec()),
        ("word/styles.xml".into(), styles_xml().as_bytes().to_vec()),
        ("word/settings.xml".into(), settings_xml(track).into_bytes()),
        ("word/_rels/document.xml.rels".into(), rels_xml().as_bytes().to_vec()),
        ("word/media/image1.png".into(), vec![0x89, b'P', b'N', b'G', 0, 1, 2, 3, 4, 250, 251, 252]),
        ("word/header1.xml".into(), format!(r#"<w:hdr {NS}><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>"#).into_bytes()),
        ("word/footer1.xml".into(), format!(r#"<w:ftr {NS}><w:p><w:r><w:t>Footer</w:t></w:r></w:p></w:ftr>"#).into_bytes()),
        ("word/numbering.xml".into(), br#"<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec()),
    ]
}

fn build_zip(entries: &[(String, Vec<u8>)], force_stored: bool) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let method = if force_stored { CompressionMethod::Stored } else { CompressionMethod::Deflated };
    let opts = SimpleFileOptions::default().compression_method(method);
    for (name, data) in entries {
        w.start_file(name.as_str(), opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn make_docx(doc_xml: &str, track: bool) -> Vec<u8> {
    build_zip(&base_entries(doc_xml, track), false)
}

fn doc_xml_of(bytes: &[u8]) -> Vec<u8> {
    let mut archive = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
    let mut xml = Vec::new();
    archive.by_name("word/document.xml").unwrap().read_to_end(&mut xml).unwrap();
    xml
}

fn sample_docx() -> Vec<u8> {
    make_docx(&sample_document_xml(), false)
}

fn code_of(err: &quire_core::AppError) -> String {
    let v = serde_json::to_value(err).unwrap();
    v["code"].as_str().unwrap().to_string()
}

fn raw_entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut a = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
    let mut out = Vec::new();
    for i in 0..a.len() {
        let mut f = a.by_index_raw(i).unwrap();
        let name = f.name().to_string();
        let mut raw = Vec::new();
        f.read_to_end(&mut raw).unwrap();
        out.push((name, raw));
    }
    out
}

fn get_blocks(store: &DocxEditStore, sid: &str, n: u32) -> Vec<quire_office_meta::docx_edit::DocxBlock> {
    store.read_blocks(sid, 0, n).unwrap().blocks
}

fn replace(p_idx: u32, hash: &str, text: &str) -> DocxPatch {
    DocxPatch::ReplaceText {
        paragraph_index: p_idx,
        base_text_hash: hash.to_string(),
        text: text.to_string(),
    }
}

#[test]
fn parse_blocks_matches_m2_paragraph_index_and_metadata() {
    let bytes = sample_docx();
    let limits = OfficeLimits::default();
    let m2 = extract_docx(&bytes, &limits).unwrap();
    let styles_set = quire_office_meta::docx_edit::parse_styles(styles_xml().as_bytes(), &limits).unwrap();
    let doc_xml = doc_xml_of(&bytes);
    let blocks = parse_blocks(&doc_xml, &styles_set, &limits).unwrap();
    assert_eq!(blocks.len(), 8);
    for (i, b) in blocks.iter().enumerate() {
        assert_eq!(b.paragraph_index, i as u32);
        assert_eq!(b.text_hash, text_hash(&b.text));
    }
    assert_eq!(blocks[0].text, "Hello world");
    assert_eq!(blocks[1].style_id.as_deref(), Some("Heading1"));
    assert_eq!(blocks[1].kind, "heading");
    assert_eq!(blocks[1].heading_level, Some(1));
    assert!(blocks[1].runs[0].bold);
    assert_eq!(blocks[2].table.as_ref().unwrap().col, 0);
    assert_eq!(blocks[2].table.as_ref().unwrap().row, 0);
    assert_eq!(blocks[3].table.as_ref().unwrap().col, 1);
    assert!(blocks[4].read_only_reasons.contains(&"drawing".to_string()));
    assert!(!blocks[4].editable);
    assert_eq!(blocks[4].text.trim(), "Img");
    assert!(blocks[6].read_only_reasons.contains(&"hyperlink".to_string()));
    assert_eq!(blocks[7].text, "Bold plain");
    assert_eq!(blocks[7].runs.len(), 2);
    assert!(blocks[7].runs[0].bold);
    assert_eq!((blocks[7].runs[0].char_start, blocks[7].runs[0].char_end), (0, 4));
    assert_eq!((blocks[7].runs[1].char_start, blocks[7].runs[1].char_end), (4, 10));

    // paragraphIndex 与 M2 DocxAnchor 逐段一致，正文（trim 后）一致。
    let non_empty: Vec<_> = blocks.iter().filter(|b| !b.text.trim().is_empty()).collect();
    assert_eq!(non_empty.len(), m2.units.len());
    for (unit, block) in m2.units.iter().zip(non_empty.iter()) {
        assert_eq!(unit.unit_index, block.paragraph_index);
        assert_eq!(unit.body.as_str(), block.text.trim());
        let loc = &unit.locator;
        let anchor_idx = loc["paragraphIndex"].as_u64().or_else(|| loc["paragraph_index"].as_u64());
        if let Some(v) = anchor_idx {
            assert_eq!(v as u32, block.paragraph_index);
        }
    }
}

#[test]
fn roundtrip_save_as_preserves_raw_zip_entries_and_patch_semantics() {
    let tmp = TempDir::new().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let src_path = tmp.path().join("source.docx");
    let bytes = sample_docx();
    std::fs::write(&src_path, &bytes).unwrap();
    let store = DocxEditStore::default();
    let limits = OfficeLimits::default();
    let info = store.open("doc-plain", &src_path, &bytes, false, &limits).unwrap();
    assert_eq!(info.block_count, 8);
    assert!(info.editable);
    assert!(info.overwrite_allowed);
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    let hash0 = blocks[0].text_hash.clone();
    let hash5 = blocks[5].text_hash.clone();
    let hash7 = blocks[7].text_hash.clone();

    let page = store.read_blocks(&sid, 2, 3).unwrap();
    assert_eq!(page.start, 2);
    assert_eq!(page.blocks.len(), 3);
    assert_eq!(page.blocks[0].paragraph_index, 2);

    let patches = vec![
        replace(0, &hash0, "你好 Quire"),
        DocxPatch::SetRunStyle {
            paragraph_index: 5,
            base_text_hash: hash5.clone(),
            char_start: 0,
            char_end: 2,
            bold: Some(true),
            italic: Some(false),
            underline: Some(true),
        },
        DocxPatch::SetRunFormat {
            paragraph_index: 5,
            base_text_hash: hash5.clone(),
            char_start: 1,
            char_end: 3,
            bold: Some(true),
            italic: None,
            underline: None,
            strike: Some(true),
            font_family: Some(Some("Consolas".into())),
            font_size_pt: Some(Some(14.0)),
            color: Some(Some("#112233".into())),
        },
        DocxPatch::SetParagraphStyle {
            paragraph_index: 5,
            base_text_hash: hash5.clone(),
            style_id: "Heading1".into(),
        },
        DocxPatch::SetParagraphFormat {
            paragraph_index: 5,
            base_text_hash: hash5.clone(),
            align: Some("center".into()),
            line_spacing: Some(Some(1.5)),
            space_before_pt: Some(Some(12.0)),
            space_after_pt: Some(Some(6.0)),
            first_line_indent_pt: Some(Some(24.0)),
            left_indent_pt: Some(Some(18.0)),
            right_indent_pt: Some(Some(9.0)),
        },
        replace(7, &hash7, "Plain replaced"),
    ];
    let result = store.apply_patches(&sid, &patches, &limits).unwrap();
    assert_eq!(result.applied, 6);
    assert!(result.warnings.contains(&"mixedRunsCollapsed".to_string()));
    let changed = result.changed.iter().find(|b| b.paragraph_index == 5).unwrap();
    assert_eq!(changed.text, "Bye");
    assert_eq!(changed.kind, "heading");
    assert_eq!(changed.heading_level, Some(1));
    let pf = changed.paragraph_format.as_ref().unwrap();
    assert_eq!(pf.align.as_deref(), Some("center"));
    assert_eq!(pf.line_spacing, Some(1.5));
    assert_eq!(pf.space_before_pt, Some(12.0));
    assert_eq!(pf.space_after_pt, Some(6.0));
    assert_eq!(pf.first_line_indent_pt, Some(24.0));
    assert_eq!(pf.left_indent_pt, Some(18.0));
    assert_eq!(pf.right_indent_pt, Some(9.0));
    let r0 = changed.runs.iter().find(|r| r.char_start == 0).unwrap();
    assert!(r0.bold && r0.underline && !r0.italic);
    let r1 = changed.runs.iter().find(|r| r.char_start == 1).unwrap();
    assert!(r1.bold && r1.strike);
    assert_eq!(r1.color.as_deref(), Some("112233"));
    assert_eq!(r1.font_family.as_deref(), Some("Consolas"));
    assert_eq!(r1.font_size_pt, Some(14.0));

    let target = tmp.path().join("out.docx");
    let saved: DocxSaveResult = store
        .save_as(&sid, &target, false, &app_data, &limits)
        .unwrap();
    assert!(saved.validated);
    assert!(saved.backup_path.is_none());
    assert_eq!(saved.fingerprint.len(), 64);
    let out = std::fs::read(&target).unwrap();
    assert_eq!(out.len() > 0, true);

    // 未改条目压缩字节逐字节一致，条目顺序一致。
    let orig_raw = raw_entries(&bytes);
    let out_raw = raw_entries(&out);
    assert_eq!(orig_raw.len(), out_raw.len());
    for ((n1, b1), (n2, b2)) in orig_raw.iter().zip(out_raw.iter()) {
        assert_eq!(n1, n2);
        if n1 != "word/document.xml" {
            assert_eq!(b1, b2, "条目 {n1} 未按原始压缩字节透传");
        }
    }
    // document.xml 仅局部改写：未改段字节片段原样保留。
    let mut archive = ZipArchive::new(Cursor::new(out.clone())).unwrap();
    let mut doc_xml = String::new();
    archive.by_name("word/document.xml").unwrap().read_to_string(&mut doc_xml).unwrap();
    assert!(doc_xml.starts_with(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#));
    assert!(doc_xml.contains("你好 Quire"));
    assert!(doc_xml.contains(r#"<w:jc w:val="center"/>"#));
    assert!(doc_xml.contains(r#"<w:color w:val="112233"/>"#));
    assert!(doc_xml.contains(r#"<w:t>Cell A1</w:t>"#));
    assert!(doc_xml.contains(r#"<w:r><w:t>Cell B1</w:t></w:r>"#));
    assert!(doc_xml.contains("Plain replaced"));
    assert!(!doc_xml.contains("mixedRunsCollapsed"));

    // 重新打开输出，回读段落与属性一致，未改段逐段一致。
    let store2 = DocxEditStore::default();
    let info2 = store2.open("doc-plain", &target, &out, false, &limits).unwrap();
    let reopened = get_blocks(&store2, &info2.session_id, 100);
    assert_eq!(reopened[0].text, "你好 Quire");
    assert_eq!(reopened[5].text, "Bye");
    assert_eq!(reopened[5].kind, "heading");
    assert_eq!(reopened[5].paragraph_format.as_ref().unwrap().align.as_deref(), Some("center"));
    for idx in [1, 2, 3, 4, 6] {
        assert_eq!(reopened[idx].text, blocks[idx].text, "未改段 {idx} 文字变化");
        assert_eq!(reopened[idx].runs, blocks[idx].runs, "未改段 {idx} 样式变化");
    }
    assert_eq!(reopened[7].text, "Plain replaced");
    // 再次另存到已存在目标返回 TARGET_EXISTS。
    let err = store
        .save_as(&sid, &target, false, &app_data, &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "TARGET_EXISTS");
    let err = store
        .save_as(&sid, &src_path, true, &app_data, &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
}

#[test]
fn atomic_batch_and_conflict_and_readonly_nodes() {
    let tmp = TempDir::new().unwrap();
    let app_data = tmp.path().join("appdata");
    let path = tmp.path().join("a.docx");
    let bytes = sample_docx();
    std::fs::write(&path, &bytes).unwrap();
    let store = DocxEditStore::default();
    let limits = OfficeLimits::default();
    let info = store.open("doc-a", &path, &bytes, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    let h0 = blocks[0].text_hash.clone();
    let h5 = blocks[5].text_hash.clone();

    // 第 1 条合法、第 2 条 hash 失配 → 整批不应用。
    let bad = vec![
        replace(0, &h0, "SHOULD ROLLBACK"),
        replace(5, "deadbeef", "NOPE"),
    ];
    let err = store.apply_patches(&sid, &bad, &limits).unwrap_err();
    assert_eq!(code_of(&err), "CONFLICT");
    let after = get_blocks(&store, &sid, 100);
    assert_eq!(after[0].text, "Hello world");
    assert_eq!(after[5].text, "Bye");

    // 复杂节点段落一律只读。
    let err = store
        .apply_patches(&sid, &[replace(4, &blocks[4].text_hash, "x")], &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_READ_ONLY_NODE");
    // v0.4.0 B6：只读原因只有 hyperlink 的段落允许文字/样式/链接补丁。
    let ok = store
        .apply_patches(&sid, &[replace(6, &blocks[6].text_hash, "Link2")], &limits)
        .unwrap();
    assert_eq!(ok.changed[0].text, "Link2");
    let err = store
        .apply_patches(&sid, &[replace(99, &h0, "x")], &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    // 不存在的样式被拒绝。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetParagraphStyle {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                style_id: "NoSuchStyle".into(),
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    // 非法颜色被拒绝。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetRunFormat {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                char_start: 0,
                char_end: 1,
                bold: None,
                italic: None,
                underline: None,
                strike: None,
                font_family: None,
                font_size_pt: None,
                color: Some(Some("#12345".into())),
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    let after = get_blocks(&store, &sid, 100);
    assert_eq!(after[0].text, "Hello world");
    assert_eq!(after[5].text, "Bye");
    let _ = app_data;
}

#[test]
fn overwrite_conflict_backup_and_draft_lifecycle() {
    let tmp = TempDir::new().unwrap();
    let app_data = tmp.path().join("appdata");
    let path = tmp.path().join("doc.docx");
    let bytes = sample_docx();
    std::fs::write(&path, &bytes).unwrap();
    let store = DocxEditStore::default();
    let limits = OfficeLimits::default();
    let info = store.open("0123456789abcdef0123456789abcdef", &path, &bytes, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    let h0 = blocks[0].text_hash.clone();
    store
        .apply_patches(&sid, &[replace(0, &h0, "Overwritten")], &limits)
        .unwrap();

    // 草稿写入、读取（stale=false），过期检测。
    let put = store.draft_put(&sid, &app_data).unwrap();
    assert!(put.updated_at.ends_with('Z'));
    let draft = store.draft_get("0123456789abcdef0123456789abcdef", &app_data).unwrap().unwrap();
    assert_eq!(draft.doc_key, "0123456789abcdef0123456789abcdef");
    assert_eq!(draft.base_fingerprint, info.fingerprint);
    assert_eq!(draft.patches.len(), 1);
    assert!(!draft.stale);
    let disk = std::fs::read(&path).unwrap();
    let mut changed_disk = disk.clone();
    changed_disk.push(0);
    std::fs::write(&path, &changed_disk).unwrap();
    let draft = store.draft_get("0123456789abcdef0123456789abcdef", &app_data).unwrap().unwrap();
    assert!(draft.stale);
    std::fs::write(&path, &disk).unwrap();

    // 指纹错误 → CONFLICT。
    let err = store
        .overwrite(&sid, "0000", true, &app_data, &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "CONFLICT");
    // 未确认告警 → DOCX_FEATURE_RISK。
    let err = store
        .overwrite(&sid, &info.fingerprint, false, &app_data, &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_FEATURE_RISK");

    let saved = store
        .overwrite(&sid, &info.fingerprint, true, &app_data, &limits)
        .unwrap();
    assert!(saved.validated);
    let backup = saved.backup_path.clone().expect("覆盖前应有备份");
    assert!(Path::new(&backup).exists());
    assert!(Path::new(&backup).starts_with(app_data.join("backups").join("0123456789abcdef0123456789abcdef")));
    assert_eq!(std::fs::read(&backup).unwrap(), disk);
    let new_disk = std::fs::read(&path).unwrap();
    assert_ne!(new_disk, disk);
    // 成功后草稿文件已清理。
    assert!(store.draft_get("0123456789abcdef0123456789abcdef", &app_data).unwrap().is_none());
    store.draft_delete("0123456789abcdef0123456789abcdef", &app_data).unwrap();
    store.draft_delete("0123456789abcdef0123456789abcdef", &app_data).unwrap();

    // 会话继续修改并覆盖：旧指纹已失效，按新指纹成功。
    let blocks2 = get_blocks(&store, &sid, 100);
    assert_eq!(blocks2[0].text, "Overwritten");
    let saved2 = store
        .overwrite(&sid, &saved.fingerprint, true, &app_data, &limits)
        .unwrap();
    assert!(saved2.backup_path.unwrap().len() > 0);

    // 关闭后会话不存在。
    store.close(&sid).unwrap();
    let err = store.close(&sid).unwrap_err();
    assert_eq!(code_of(&err), "NOT_FOUND");
    let err = store.read_blocks(&sid, 0, 1).unwrap_err();
    assert_eq!(code_of(&err), "NOT_FOUND");
}

#[test]
fn complex_nodes_and_feature_risks_and_track_revisions() {
    let tmp = TempDir::new().unwrap();
    let limits = OfficeLimits::default();
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document {NS}><w:body>
<w:p><w:ins w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z"><w:r><w:t>ins</w:t></w:r></w:ins></w:p>
<w:p><m:oMath><m:r><m:t>x^2</m:t></m:r></m:oMath></w:p>
<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>
<w:p><w:sdt><w:sdtContent><w:r><w:t>ctrl</w:t></w:r></w:sdtContent></w:sdt></w:p>
<w:p><w:bookmarkStart w:id="0" w:name="bm"/><w:r><w:t>bm text</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>
<w:p><w:r><w:t>Normal</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let bytes = make_docx(&doc, false);
    let path = tmp.path().join("complex.docx");
    std::fs::write(&path, &bytes).unwrap();
    let store = DocxEditStore::default();
    let info = store.open("doc-complex", &path, &bytes, false, &limits).unwrap();
    let blocks = get_blocks(&store, &info.session_id, 100);
    let expected: [(&str, u32); 5] = [
        ("revision", 0),
        ("math", 1),
        ("field", 2),
        ("sdt", 3),
        ("bookmark", 4),
    ];
    for (reason, idx) in expected {
        assert!(
            blocks[idx as usize].read_only_reasons.iter().any(|r| r == reason),
            "段落 {idx} 缺少只读原因 {reason}，实际 {:?}",
            blocks[idx as usize].read_only_reasons
        );
        assert!(!blocks[idx as usize].editable);
        let err = store
            .apply_patches(
                &info.session_id,
                &[replace(idx, &blocks[idx as usize].text_hash, "changed")],
                &limits,
            )
            .unwrap_err();
        assert_eq!(code_of(&err), "DOCX_READ_ONLY_NODE");
    }
    assert!(blocks[5].editable);

    // .docm + vbaProject.bin
    let mut docm_entries = base_entries(&sample_document_xml(), false);
    docm_entries.push(("word/vbaProject.bin".into(), vec![1, 2, 3, 4]));
    let docm_bytes = build_zip(&docm_entries, false);
    let docm_path = tmp.path().join("macro.docm");
    std::fs::write(&docm_path, &docm_bytes).unwrap();
    let info = store.open("doc-docm", &docm_path, &docm_bytes, true, &limits).unwrap();
    assert!(!info.overwrite_allowed);
    assert!(info.warnings.iter().any(|w| w == "docm"));
    assert!(info.warnings.iter().any(|w| w == "macro"));
    let blocks = get_blocks(&store, &info.session_id, 100);
    let err = store
        .apply_patches(&info.session_id, &[replace(0, &blocks[0].text_hash, "x")], &limits)
        .unwrap();
    let _ = err;
    let err = store
        .overwrite(&info.session_id, &info.fingerprint, true, &tmp.path().join("app"), &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_FEATURE_RISK");

    // _xmlsignatures/
    let mut sig_entries = base_entries(&sample_document_xml(), false);
    sig_entries.push(("_xmlsignatures/sig1.xml".into(), b"<sig/>".to_vec()));
    let sig_bytes = build_zip(&sig_entries, false);
    let sig_path = tmp.path().join("signed.docx");
    std::fs::write(&sig_path, &sig_bytes).unwrap();
    let info = store.open("doc-signed", &sig_path, &sig_bytes, false, &limits).unwrap();
    assert!(!info.overwrite_allowed);
    assert!(info.warnings.iter().any(|w| w == "digitalSignature"));
    let err = store
        .overwrite(&info.session_id, &info.fingerprint, true, &tmp.path().join("app"), &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_FEATURE_RISK");

    // settings.xml trackRevisions → 整篇只读。
    let track_entries = base_entries(&sample_document_xml(), true);
    let track_bytes = build_zip(&track_entries, false);
    let track_path = tmp.path().join("track.docx");
    std::fs::write(&track_path, &track_bytes).unwrap();
    let info = store.open("doc-track", &track_path, &track_bytes, false, &limits).unwrap();
    assert!(!info.editable);
    assert_eq!(info.read_only_reason.as_deref(), Some("trackRevisions"));
    assert!(info.warnings.iter().any(|w| w == "trackRevisions"));
    let blocks = get_blocks(&store, &info.session_id, 100);
    assert!(blocks.iter().all(|b| !b.editable && b.read_only_reasons.contains(&"revision".to_string())));
    let err = store
        .apply_patches(&info.session_id, &[replace(1, &blocks[1].text_hash, "x")], &limits)
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_READ_ONLY_NODE");
}

#[test]
fn patch_json_contract_and_validation_package_rejects_tamper() {
    // 最新 JSON 形状（camelCase tag type，nullable 双 Option）。
    let p: DocxPatch = serde_json::from_str(
        "{\"type\":\"setRunFormat\",\"paragraphIndex\":2,\"baseTextHash\":\"h\",\"charStart\":0,\"charEnd\":3,\"bold\":true,\"fontFamily\":null,\"fontSizePt\":12.5,\"color\":\"#abcdef\"}",
    )
    .unwrap();
    match &p {
        DocxPatch::SetRunFormat {
            font_family,
            font_size_pt,
            color,
            ..
        } => {
            assert_eq!(font_family.clone(), Some(None));
            assert_eq!(*font_size_pt, Some(Some(12.5)));
            assert_eq!(*color, Some(Some("#abcdef".to_string())));
        }
        _ => panic!("wrong variant"),
    }
    let p2 = DocxPatch::SetParagraphFormat {
        paragraph_index: 0,
        base_text_hash: "h".into(),
        align: None,
        line_spacing: Some(None),
        space_before_pt: Some(Some(3.0)),
        space_after_pt: None,
        first_line_indent_pt: None,
        left_indent_pt: None,
        right_indent_pt: None,
    };
    let j = serde_json::to_value(&p2).unwrap();
    assert_eq!(j["type"], "setParagraphFormat");
    assert_eq!(j["lineSpacing"], serde_json::Value::Null);
    assert_eq!(j["spaceBeforePt"], 3.0);

    // validate_package 拒绝未改条目的压缩字节变化。
    let tmp = TempDir::new().unwrap();
    let bytes = sample_docx();
    let path = tmp.path().join("tamper.docx");
    std::fs::write(&path, &bytes).unwrap();
    let limits = OfficeLimits::default();
    let store = DocxEditStore::default();
    let info = store.open("doc-tamper", &path, &bytes, false, &limits).unwrap();
    let blocks = get_blocks(&store, &info.session_id, 100);
    let h0 = blocks[0].text_hash.clone();
    store
        .apply_patches(&info.session_id, &[replace(0, &h0, "Changed")], &limits)
        .unwrap();
    let sid = info.session_id;
    let target = tmp.path().join("ok.docx");
    store.save_as(&sid, &target, false, &tmp.path().join("app"), &limits).unwrap();
    let out = std::fs::read(&target).unwrap();
    let mut archive = ZipArchive::new(Cursor::new(out.clone())).unwrap();
    let mut new_doc_xml = Vec::new();
    archive.by_name("word/document.xml").unwrap().read_to_end(&mut new_doc_xml).unwrap();
    // 构造一份篡改了 header 的包，validate_package 应失败。
    let mut entries = base_entries(&sample_document_xml(), false);
    for e in entries.iter_mut() {
        if e.0 == "word/document.xml" {
            e.1 = new_doc_xml.clone();
        }
        if e.0 == "word/header1.xml" {
            e.1 = b"<w:hdr/>".to_vec();
        }
    }
    let tampered = build_zip(&entries, false);
    let changed: std::collections::BTreeSet<u32> = [0u32].into_iter().collect();
    let styles = quire_office_meta::docx_edit::parse_styles(styles_xml().as_bytes(), &limits).unwrap();
    let expected = parse_blocks(&new_doc_xml, &styles, &limits).unwrap();
    let orig_blocks = blocks;
    let err = validate_package(
        &bytes,
        &tampered,
        &new_doc_xml,
        &expected,
        &orig_blocks,
        &changed,
        &styles,
        &limits,
        &quire_office_meta::docx_edit::package::AllowedChanges::document_only(),
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");
    let _: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let _: ErrorCode = err.code();
}
#[test]
fn v040_b4_allowed_change_set_controls_passthrough_and_additions() {
    use quire_office_meta::docx_edit::package::{
        build_package_with, AllowedChanges, PackageParts, PART_RELS,
    };
    let limits = OfficeLimits::default();
    let doc_xml = sample_document_xml();
    let orig = make_docx(&doc_xml, false);
    let styles = quire_office_meta::docx_edit::parse_styles(styles_xml().as_bytes(), &limits).unwrap();
    let blocks = parse_blocks(doc_xml.as_bytes(), &styles, &limits).unwrap();
    let changed: std::collections::BTreeSet<u32> = Default::default();

    // 原样输出（仅 document 允许改动）：通过。
    let same = build_package(&orig, doc_xml.as_bytes(), &limits).unwrap();
    validate_package(
        &orig, &same, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &AllowedChanges::document_only(),
    )
    .unwrap();

    // 篡改 header（不在允许集合）→ 失败；把 header 加入允许集合 → 通过。
    let mut entries = base_entries(&doc_xml, false);
    for e in entries.iter_mut() {
        if e.0 == "word/header1.xml" {
            e.1 = b"<w:hdr/>".to_vec();
        }
    }
    let tampered = build_zip(&entries, false);
    let err = validate_package(
        &orig, &tampered, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &AllowedChanges::document_only(),
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");
    let mut allow_header = AllowedChanges::document_only();
    allow_header.allow("word/header1.xml");
    validate_package(
        &orig, &tampered, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &allow_header,
    )
    .unwrap();

    // 条目顺序变化：即使允许改动的条目也不能重排。
    let mut swapped = base_entries(&doc_xml, false);
    let idx_doc = swapped.iter().position(|e| e.0 == "word/document.xml").unwrap();
    let idx_styles = swapped.iter().position(|e| e.0 == "word/styles.xml").unwrap();
    swapped.swap(idx_doc, idx_styles);
    let swapped_out = build_zip(&swapped, false);
    let err = validate_package(
        &orig, &swapped_out, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &AllowedChanges::document_only(),
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");

    // 未允许的新增部件（追加在末尾）→ 失败；allow_new 后 → 通过；声明了却没写入 → 失败。
    let numbering = br#"<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#;
    let parts = PackageParts {
        document_xml: doc_xml.as_bytes(),
        replacements: vec![],
        additions: vec![("word/newpart.xml", numbering.to_vec())],
    };
    let with_numbering = build_package_with(&orig, &parts, &limits).unwrap();
    let err = validate_package(
        &orig, &with_numbering, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &AllowedChanges::document_only(),
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");
    let mut allow_new = AllowedChanges::document_only();
    allow_new.allow_new("word/newpart.xml");
    validate_package(
        &orig, &with_numbering, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &allow_new,
    )
    .unwrap();
    let err = validate_package(
        &orig, &same, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &allow_new,
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");

    // 已有部件替换：rels 未允许时失败，允许后通过；被允许的 rels 也必须是良构 XML。
    let new_rels = format!("{}\n", String::from_utf8(rels_xml().as_bytes().to_vec()).unwrap());
    let parts_rels = PackageParts {
        document_xml: doc_xml.as_bytes(),
        replacements: vec![(PART_RELS, new_rels.clone().into_bytes())],
        additions: vec![],
    };
    let with_rels = build_package_with(&orig, &parts_rels, &limits).unwrap();
    let err = validate_package(
        &orig, &with_rels, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &AllowedChanges::document_only(),
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");
    let mut allow_rels = AllowedChanges::document_only();
    allow_rels.allow(PART_RELS);
    validate_package(
        &orig, &with_rels, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &allow_rels,
    )
    .unwrap();
    let parts_bad_rels = PackageParts {
        document_xml: doc_xml.as_bytes(),
        replacements: vec![(PART_RELS, b"<Relationships><broken>".to_vec())],
        additions: vec![],
    };
    let bad_rels = build_package_with(&orig, &parts_bad_rels, &limits).unwrap();
    let err = validate_package(
        &orig, &bad_rels, doc_xml.as_bytes(), &blocks, &blocks, &changed, &styles, &limits,
        &allow_rels,
    )
    .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_VALIDATION_FAILED");
}

#[test]
fn v040_b5_list_roundtrip_and_validation() {
    use quire_office_meta::docx_edit::DocxPatch;
    let limits = OfficeLimits::default();
    let key = "0123456789abcdef0123456789abcdef";
    let doc_xml = sample_document_xml();
    // 原包不含 numbering.xml。
    let entries: Vec<(String, Vec<u8>)> = base_entries(&doc_xml, false)
        .into_iter()
        .filter(|e| e.0 != "word/numbering.xml")
        .collect();
    let orig = build_zip(&entries, false);
    let tmp = TempDir::new().unwrap();
    let src = tmp.path().join("in.docx");
    std::fs::write(&src, &orig).unwrap();
    let store = DocxEditStore::default();
    let info = store.open(key, &src, &orig, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    assert!(blocks.iter().all(|b| b.list.is_none()));
    let h0 = blocks[0].text_hash.clone();
    let h3 = blocks[3].text_hash.clone(); // tableCell "Cell A1"

    // 长度不等 / 非列表段落 changeListLevel / hash 冲突整批不写。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetList {
                paragraph_indexes: vec![0, 3],
                base_text_hashes: vec![h0.clone()],
                list_kind: "bullet".into(),
                numbering_mode: None,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::ChangeListLevel {
                paragraph_indexes: vec![0],
                base_text_hashes: vec![h0.clone()],
                delta: 1,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    let msg = format!("{err:?}");
    assert!(msg.contains("notListParagraph") || msg.contains("不是列表段落"), "{msg}");
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetList {
                paragraph_indexes: vec![0, 3],
                base_text_hashes: vec![h0.clone(), "badhash".into()],
                list_kind: "bullet".into(),
                numbering_mode: None,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "CONFLICT");
    assert!(get_blocks(&store, &sid, 100).iter().all(|b| b.list.is_none()));

    // 设置项目符号列表（正文 + 表格内段落），再对 idx0 升一级。
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetList {
                paragraph_indexes: vec![0, 3],
                base_text_hashes: vec![h0.clone(), h3.clone()],
                list_kind: "bullet".into(),
                numbering_mode: Some("continue".into()),
            }],
            &limits,
        )
        .unwrap();
    assert_eq!(res.applied, 1);
    let b = get_blocks(&store, &sid, 100);
    assert_eq!(b[0].list.as_ref().unwrap().list_kind, "bullet");
    assert_eq!(b[0].list.as_ref().unwrap().level, 0);
    assert_eq!(b[3].list.as_ref().unwrap().list_kind, "bullet");
    assert!(b[1].list.is_none());
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::ChangeListLevel {
                paragraph_indexes: vec![0],
                base_text_hashes: vec![h0.clone()],
                delta: 1,
            }],
            &limits,
        )
        .unwrap();
    assert!(res.warnings.is_empty());
    let b = get_blocks(&store, &sid, 100);
    assert_eq!(b[0].list.as_ref().unwrap().level, 1);
    // 降两级：0 之后再降越界 → warning listLevelLimit 且保持 0。
    store
        .apply_patches(
            &sid,
            &[DocxPatch::ChangeListLevel {
                paragraph_indexes: vec![0],
                base_text_hashes: vec![h0.clone()],
                delta: -1,
            }],
            &limits,
        )
        .unwrap();
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::ChangeListLevel {
                paragraph_indexes: vec![0],
                base_text_hashes: vec![h0.clone()],
                delta: -1,
            }],
            &limits,
        )
        .unwrap();
    assert!(res.warnings.iter().any(|w| w == "listLevelLimit"));
    let b = get_blocks(&store, &sid, 100);
    assert_eq!(b[0].list.as_ref().unwrap().level, 0);

    // 另存：未允许条目压缩字节一致，numbering 追加在 zip 末尾，重新打开列表属性仍正确。
    let target = tmp.path().join("out.docx");
    let saved = store
        .save_as(&sid, &target, false, &tmp.path().join("app"), &limits)
        .unwrap();
    assert!(saved.validated);
    let out_bytes = std::fs::read(&target).unwrap();
    let orig_raw: Vec<(String, Vec<u8>)> = {
        let mut a = ZipArchive::new(Cursor::new(orig.clone())).unwrap();
        (0..a.len())
            .map(|i| {
                let f = a.by_index_raw(i).unwrap();
                (f.name().to_string(), Vec::new())
            })
            .collect()
    };
    let out_names: Vec<String> = {
        let mut a = ZipArchive::new(Cursor::new(out_bytes.clone())).unwrap();
        (0..a.len()).map(|i| a.by_index_raw(i).unwrap().name().to_string()).collect()
    };
    assert_eq!(&out_names[..orig_raw.len()], &orig_raw.iter().map(|e| e.0.clone()).collect::<Vec<_>>()[..]);
    assert_eq!(out_names.last().map(|s| s.as_str()), Some("word/numbering.xml"));
    let reopened = DocxEditStore::default();
    let info2 = reopened.open(key, &target, &out_bytes, false, &limits).unwrap();
    let b2 = get_blocks(&reopened, &info2.session_id, 100);
    assert_eq!(b2[0].list.as_ref().unwrap().list_kind, "bullet");
    assert_eq!(b2[3].list.as_ref().unwrap().list_kind, "bullet");
    assert!(b2[1].list.is_none());

    // numbered + restart：新建带 startOverride 的 num，且不复用已有编号。
    let h1 = b2[1].text_hash.clone();
    let res = reopened
        .apply_patches(
            &info2.session_id,
            &[DocxPatch::SetList {
                paragraph_indexes: vec![1, 5],
                base_text_hashes: vec![h1, b2[5].text_hash.clone()],
                list_kind: "numbered".into(),
                numbering_mode: Some("restart".into()),
            }],
            &limits,
        )
        .unwrap();
    assert_eq!(res.applied, 1);
    let b3 = get_blocks(&reopened, &info2.session_id, 100);
    let l1 = b3[1].list.as_ref().unwrap();
    let l4 = b3[5].list.as_ref().unwrap();
    assert_eq!(l1.list_kind, "numbered");
    assert_eq!(l1.num_id, l4.num_id);
    let out2 = tmp.path().join("out2.docx");
    reopened
        .save_as(&info2.session_id, &out2, false, &tmp.path().join("app"), &limits)
        .unwrap();
    let mut a = ZipArchive::new(Cursor::new(std::fs::read(&out2).unwrap())).unwrap();
    let mut numbering = String::new();
    a.by_name("word/numbering.xml").unwrap().read_to_string(&mut numbering).unwrap();
    assert!(numbering.contains("startOverride"));
    let mut ct = String::new();
    a.by_name("[Content_Types].xml").unwrap().read_to_string(&mut ct).unwrap();
    assert!(ct.contains("/word/numbering.xml"));
    let mut rels = String::new();
    a.by_name("word/_rels/document.xml.rels").unwrap().read_to_string(&mut rels).unwrap();
    assert!(rels.contains("relationships/numbering"));

    // 取消列表保留其他段落属性。
    let h0b = b3[0].text_hash.clone();
    reopened
        .apply_patches(
            &info2.session_id,
            &[DocxPatch::SetList {
                paragraph_indexes: vec![0],
                base_text_hashes: vec![h0b],
                list_kind: "none".into(),
                numbering_mode: None,
            }],
            &limits,
        )
        .unwrap();
    let b4 = get_blocks(&reopened, &info2.session_id, 100);
    assert!(b4[0].list.is_none());
}

#[test]
fn v040_b5_unknown_patch_draft_reads_as_none() {
    let tmp = TempDir::new().unwrap();
    let app = tmp.path().join("app");
    let dir = app.join("drafts");
    std::fs::create_dir_all(&dir).unwrap();
    let key = "fedcba9876543210fedcba9876543210";
    let draft = format!(
        r#"{{"docKey":"{key}","baseFingerprint":"x","patches":[{{"type":"futurePatch","foo":1}}],"updatedAt":"2026-01-01T00:00:00Z","sourcePath":"C:/x.docx"}}"#
    );
    std::fs::write(dir.join(format!("{key}.docx-draft.json")), draft).unwrap();
    let store = DocxEditStore::default();
    let got = store.draft_get(key, &app).unwrap();
    assert!(got.is_none());
}

#[test]
fn v040_b6_hyperlink_patch_roundtrip_and_safety() {
    use quire_office_meta::docx_edit::{DocxHyperlinkTarget, DocxPatch};
    let limits = OfficeLimits::default();
    let key = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let doc_xml = sample_document_xml().replace(
        "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>",
        "<w:p><w:bookmarkStart w:id=\"9\" w:name=\"sec1\"/><w:bookmarkEnd w:id=\"9\"/><w:bookmarkStart w:id=\"8\" w:name=\"_GoBack\"/><w:bookmarkEnd w:id=\"8\"/><w:r><w:t>Anchor</w:t></w:r></w:p>\n<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>",
    );
    let orig = build_zip(&base_entries(&doc_xml, false), false);
    let tmp = TempDir::new().unwrap();
    let src = tmp.path().join("in.docx");
    std::fs::write(&src, &orig).unwrap();
    let store = DocxEditStore::default();
    let info = store.open(key, &src, &orig, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    let h0 = blocks[0].text_hash.clone();
    assert_eq!(blocks[0].text, "Hello world");
    let bookmark_block = blocks.iter().find(|b| b.text == "Anchor").unwrap();
    assert!(bookmark_block.read_only_reasons.contains(&"bookmark".to_string()));
    let link_block = blocks.iter().find(|b| b.text == "Link").unwrap();
    assert_eq!(link_block.read_only_reasons, vec!["hyperlink".to_string()]);
    assert_eq!(link_block.hyperlinks.len(), 1);

    // 书签列表过滤 _GoBack。
    let bms = store.list_bookmarks(&sid).unwrap();
    assert_eq!(bms.len(), 1);
    assert_eq!(bms[0].name, "sec1");
    assert_eq!(bms[0].paragraph_index, bookmark_block.paragraph_index);

    // 不支持的协议。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetHyperlink {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                char_start: 0,
                char_end: 5,
                target: DocxHyperlinkTarget::External { url: "javascript:alert(1)".into() },
                text: None,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    assert!(format!("{err:?}").contains("unsupportedLinkScheme"));
    // 不存在的书签。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetHyperlink {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                char_start: 0,
                char_end: 5,
                target: DocxHyperlinkTarget::Anchor { bookmark: "nope".into() },
                text: None,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    assert!(format!("{err:?}").contains("bookmarkNotFound"));
    // 含书签段落仍只读。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::ReplaceText {
                paragraph_index: bookmark_block.paragraph_index,
                base_text_hash: bookmark_block.text_hash.clone(),
                text: "x".into(),
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "DOCX_READ_ONLY_NODE");

    // 外部链接：新建 rels 关系，选区成为 w:hyperlink。
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetHyperlink {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                char_start: 0,
                char_end: 5,
                target: DocxHyperlinkTarget::External { url: "https://example.com/a?b=1".into() },
                text: None,
            }],
            &limits,
        )
        .unwrap();
    let b0 = &res.changed[0];
    assert_eq!(b0.text, "Hello world");
    assert_eq!(b0.hyperlinks.len(), 1);
    assert_eq!(b0.hyperlinks[0].char_start, 0);
    assert_eq!(b0.hyperlinks[0].char_end, 5);
    match &b0.hyperlinks[0].target {
        DocxHyperlinkTarget::External { url } => assert_eq!(url, "https://example.com/a?b=1"),
        _ => panic!("expect external"),
    }
    // 锚点链接：不加 rels 关系。
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetHyperlink {
                paragraph_index: 0,
                base_text_hash: h0.clone(),
                char_start: 6,
                char_end: 11,
                target: DocxHyperlinkTarget::Anchor { bookmark: "sec1".into() },
                text: None,
            }],
            &limits,
        )
        .unwrap();
    let b0 = &res.changed[0];
    assert_eq!(b0.hyperlinks.len(), 2);
    match &b0.hyperlinks[1].target {
        DocxHyperlinkTarget::Anchor { bookmark } => assert_eq!(bookmark, "sec1"),
        _ => panic!("expect anchor"),
    }

    // 修改已有链接目标（选区内完整包含链接）：视为修改该链接。
    let hl_hash = link_block.text_hash.clone();
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetHyperlink {
                paragraph_index: link_block.paragraph_index,
                base_text_hash: hl_hash.clone(),
                char_start: 0,
                char_end: 4,
                target: DocxHyperlinkTarget::External { url: "https://new.example".into() },
                text: Some("NewLink".into()),
            }],
            &limits,
        )
        .unwrap();
    let bl = &res.changed[0];
    assert_eq!(bl.text, "NewLink");
    assert_eq!(bl.hyperlinks.len(), 1);
    match &bl.hyperlinks[0].target {
        DocxHyperlinkTarget::External { url } => assert_eq!(url, "https://new.example"),
        _ => panic!("expect external"),
    }
    let new_hash = bl.text_hash.clone();

    // 另存并校验包：rels 允许变动且新关系存在。
    let target = tmp.path().join("out.docx");
    store
        .save_as(&sid, &target, false, &tmp.path().join("app"), &limits)
        .unwrap();
    let saved = std::fs::read(&target).unwrap();
    let mut a = ZipArchive::new(Cursor::new(saved.clone())).unwrap();
    let mut rels = String::new();
    a.by_name("word/_rels/document.xml.rels").unwrap().read_to_string(&mut rels).unwrap();
    assert!(rels.contains("https://example.com/a?b=1"));
    assert!(rels.contains("https://new.example"));
    assert!(rels.contains("TargetMode=\"External\""));
    let mut doc_saved = String::new();
    a.by_name("word/document.xml").unwrap().read_to_string(&mut doc_saved).unwrap();
    assert!(doc_saved.contains("<w:color w:val=\"0563C1\"/>"), "saved docx link run should carry blue color: {doc_saved}");
    assert!(doc_saved.contains("<w:u w:val=\"single\"/>"), "saved docx link run should carry underline: {doc_saved}");

    // 移除链接：外壳消失、文字与格式保留、不再被引用的关系被删除。
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::RemoveHyperlink {
                paragraph_index: link_block.paragraph_index,
                base_text_hash: new_hash,
                char_start: 0,
                char_end: 7,
            }],
            &limits,
        )
        .unwrap();
    let bl2 = &res.changed[0];
    assert_eq!(bl2.text, "NewLink");
    assert!(bl2.hyperlinks.is_empty());
    assert!(bl2.editable || !bl2.read_only_reasons.contains(&"hyperlink".to_string()));
    let target2 = tmp.path().join("out2.docx");
    store
        .save_as(&sid, &target2, false, &tmp.path().join("app"), &limits)
        .unwrap();
    let saved2 = std::fs::read(&target2).unwrap();
    let mut a = ZipArchive::new(Cursor::new(saved2.clone())).unwrap();
    let mut rels2 = String::new();
    a.by_name("word/_rels/document.xml.rels").unwrap().read_to_string(&mut rels2).unwrap();
    assert!(!rels2.contains("https://new.example"));
    let mut doc2 = String::new();
    a.by_name("word/document.xml").unwrap().read_to_string(&mut doc2).unwrap();
    assert!(!doc2.contains("NewLink</w:t></w:r></w:hyperlink>"));
    let nl_pos = doc2.find("NewLink").expect("unlinked text remains");
    let run_start = doc2[..nl_pos].rfind("<w:r>").unwrap();
    let unlinked_run = &doc2[run_start..nl_pos];
    assert!(!unlinked_run.contains("0563C1"), "removing a hyperlink should strip link color from its run: {unlinked_run}");
    assert!(!unlinked_run.contains("<w:u "), "removing a hyperlink should strip underline from its run: {unlinked_run}");
    // 重新打开后链接状态保留。
    let reopened = DocxEditStore::default();
    let info2 = reopened.open(key, &target2, &saved2, false, &limits).unwrap();
    let blocks2 = get_blocks(&reopened, &info2.session_id, 100);
    let b0b = blocks2.iter().find(|b| b.paragraph_index == 0).unwrap();
    assert_eq!(b0b.hyperlinks.len(), 2);
    let blb = blocks2.iter().find(|b| b.text == "NewLink").unwrap();
    assert!(blb.hyperlinks.is_empty());
}

#[test]
fn v040_b7_section_page_margins_roundtrip() {
    use quire_office_meta::docx_edit::DocxPatch;
    let limits = OfficeLimits::default();
    let key = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    let sect = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>"#;
    let doc_xml = sample_document_xml().replace("</w:body>", &format!("{sect}</w:body>"));
    let orig = build_zip(&base_entries(&doc_xml, false), false);
    let tmp = TempDir::new().unwrap();
    let src = tmp.path().join("in.docx");
    std::fs::write(&src, &orig).unwrap();
    let store = DocxEditStore::default();
    let info = store.open(key, &src, &orig, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let sections = store.page_setup(&sid).unwrap();
    assert_eq!(sections.len(), 1);
    assert_eq!(sections[0].index, 0);
    assert!((sections[0].page_width_cm - 21.0).abs() < 0.02);
    assert!((sections[0].page_height_cm - 29.7).abs() < 0.02);
    assert!((sections[0].margin_top_cm - 2.54).abs() < 0.01);
    assert!((sections[0].margin_left_cm - 3.18).abs() < 0.02);
    assert_eq!(sections[0].orientation, "portrait");

    // 校验失败：负值、左右之和≥页宽、缺 sectionIndex。
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetSectionPageMargins {
                apply_to: "document".into(),
                section_index: None,
                margin_top_cm: -1.0,
                margin_bottom_cm: 2.0,
                margin_left_cm: 2.0,
                margin_right_cm: 2.0,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    assert!(format!("{err:?}").contains("marginTooLarge"));
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetSectionPageMargins {
                apply_to: "document".into(),
                section_index: None,
                margin_top_cm: 2.0,
                margin_bottom_cm: 2.0,
                margin_left_cm: 11.0,
                margin_right_cm: 11.0,
            }],
            &limits,
        )
        .unwrap_err();
    assert!(format!("{err:?}").contains("marginTooLarge"));
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::SetSectionPageMargins {
                apply_to: "section".into(),
                section_index: None,
                margin_top_cm: 2.0,
                margin_bottom_cm: 2.0,
                margin_left_cm: 2.0,
                margin_right_cm: 2.0,
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");

    // 修改页边距：只改 top/bottom/left/right，header/footer/gutter 保留。
    store
        .apply_patches(
            &sid,
            &[DocxPatch::SetSectionPageMargins {
                apply_to: "document".into(),
                section_index: None,
                margin_top_cm: 2.0,
                margin_bottom_cm: 1.5,
                margin_left_cm: 2.5,
                margin_right_cm: 2.25,
            }],
            &limits,
        )
        .unwrap();
    let sections = store.page_setup(&sid).unwrap();
    assert!((sections[0].margin_top_cm - 2.0).abs() < 0.01);
    assert!((sections[0].margin_bottom_cm - 1.5).abs() < 0.01);
    assert!((sections[0].margin_left_cm - 2.5).abs() < 0.01);
    assert!((sections[0].margin_right_cm - 2.25).abs() < 0.01);
    let target = tmp.path().join("out.docx");
    store
        .save_as(&sid, &target, false, &tmp.path().join("app"), &limits)
        .unwrap();
    let saved = std::fs::read(&target).unwrap();
    let saved_xml = String::from_utf8_lossy(&{
        let mut a = ZipArchive::new(Cursor::new(saved.clone())).unwrap();
        let mut v = Vec::new();
        a.by_name("word/document.xml").unwrap().read_to_end(&mut v).unwrap();
        v
    })
    .into_owned();
    assert!(saved_xml.contains("w:header=\"851\""));
    assert!(saved_xml.contains("w:footer=\"992\""));
    let reopened = DocxEditStore::default();
    let info2 = reopened.open(key, &target, &saved, false, &limits).unwrap();
    let sec2 = reopened.page_setup(&info2.session_id).unwrap();
    assert!((sec2[0].margin_top_cm - 2.0).abs() < 0.01);

    // 两节文档：只改指定节。
    let two = sample_document_xml().replace(
        "<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>",
        "<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1000\" w:right=\"1000\" w:bottom=\"1000\" w:left=\"1000\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/></w:sectPr></w:pPr><w:r><w:t>Hello world</w:t></w:r></w:p>",
    ).replace("</w:body>", &format!("{sect}</w:body>"));
    let orig2 = build_zip(&base_entries(&two, false), false);
    let src2 = tmp.path().join("in2.docx");
    std::fs::write(&src2, &orig2).unwrap();
    let store2 = DocxEditStore::default();
    let info3 = store2.open(key, &src2, &orig2, false, &limits).unwrap();
    let secs = store2.page_setup(&info3.session_id).unwrap();
    assert_eq!(secs.len(), 2);
    store2
        .apply_patches(
            &info3.session_id,
            &[DocxPatch::SetSectionPageMargins {
                apply_to: "section".into(),
                section_index: Some(0),
                margin_top_cm: 3.0,
                margin_bottom_cm: 3.0,
                margin_left_cm: 3.0,
                margin_right_cm: 3.0,
            }],
            &limits,
        )
        .unwrap();
    let secs = store2.page_setup(&info3.session_id).unwrap();
    assert!((secs[0].margin_top_cm - 3.0).abs() < 0.01);
    assert!((secs[1].margin_top_cm - 2.54).abs() < 0.01);
}

#[test]
fn v040_third_round_hyperlink_replace_text_preserves_link_runs() {
    use quire_office_meta::docx_edit::DocxPatch;
    let limits = OfficeLimits::default();
    let doc_xml = sample_document_xml().replace(
        r#"<w:p><w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>"#,
        r#"<w:p><w:r><w:t>Visit </w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink><w:r><w:t> now</w:t></w:r></w:p>"#,
    );
    let bytes = make_docx(&doc_xml, false);
    let tmp = TempDir::new().unwrap();
    let src = tmp.path().join("link-mixed.docx");
    std::fs::write(&src, &bytes).unwrap();
    let store = DocxEditStore::default();
    let info = store.open("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", &src, &bytes, false, &limits).unwrap();
    let sid = info.session_id.clone();
    let blocks = get_blocks(&store, &sid, 100);
    let block = blocks.iter().find(|b| b.text == "Visit Link now").unwrap();
    assert_eq!(block.read_only_reasons, vec!["hyperlink".to_string()]);
    let res = store
        .apply_patches(
            &sid,
            &[DocxPatch::ReplaceText {
                paragraph_index: block.paragraph_index,
                base_text_hash: block.text_hash.clone(),
                text: "Please visit Link later".into(),
            }],
            &limits,
        )
        .unwrap();
    assert_eq!(res.changed[0].text, "Please visit Link later");
    assert_eq!(res.changed[0].hyperlinks.len(), 1);
    assert_eq!(res.changed[0].hyperlinks[0].char_start, 13);
    assert_eq!(res.changed[0].hyperlinks[0].char_end, 17);
    let out_path = tmp.path().join("out.docx");
    store.save_as(&sid, &out_path, false, &tmp.path().join("app"), &limits).unwrap();
    let out_bytes = std::fs::read(&out_path).unwrap();
    let xml = String::from_utf8(doc_xml_of(&out_bytes)).unwrap();
    assert!(xml.contains("<w:hyperlink"), "hyperlink wrapper must remain: {xml}");
    assert!(xml.contains("Please visit "), "outside prefix updated: {xml}");
    assert!(xml.contains(" later"), "outside suffix updated: {xml}");
    assert!(xml.contains("<w:t>Link</w:t>") || xml.contains("<w:t xml:space=\"preserve\">Link</w:t>"), "link text untouched: {xml}");
    let updated = get_blocks(&store, &sid, 100);
    let updated = updated.iter().find(|b| b.paragraph_index == block.paragraph_index).unwrap();
    let err = store
        .apply_patches(
            &sid,
            &[DocxPatch::ReplaceText {
                paragraph_index: block.paragraph_index,
                base_text_hash: updated.text_hash.clone(),
                text: "Please visit Lnk later".into(),
            }],
            &limits,
        )
        .unwrap_err();
    assert_eq!(code_of(&err), "INVALID_ARGUMENT");
    assert!(format!("{err:?}").contains("docxLinkLocked"));
}
