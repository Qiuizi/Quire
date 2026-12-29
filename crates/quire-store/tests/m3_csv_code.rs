use std::time::Instant;

use quire_core::AppError;
use quire_store::code_doc;
use quire_store::csv_doc::{CsvEditStore, CsvOpenOptions, CsvPatch};
use quire_store::edit_text::{draft_put, read_text_for_edit, save_text_document};
use tempfile::tempdir;

fn patch(row: u32, col: u32, value: &str) -> CsvPatch {
    CsvPatch { row, col, value: Some(value.to_string()), clear: None }
}

fn open_default(store: &CsvEditStore, path: &std::path::Path) -> quire_store::csv_doc::CsvOpenResult {
    store.open("doc-key", path, CsvOpenOptions::default()).unwrap()
}

#[test]
fn csv_100k_rows_streaming_window_patch_and_lossless_save_as() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("big.csv");
    let mut text = String::with_capacity(3_000_000);
    text.push_str("id,name,note\n");
    for i in 0..100_000u32 {
        text.push_str(&format!("{i},名称{i},00123\n"));
    }
    std::fs::write(&path, text.as_bytes()).unwrap();

    let store = CsvEditStore::default();
    let t0 = Instant::now();
    let opened = open_default(&store, &path);
    let open_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(opened.row_count, 100_001);
    assert_eq!(opened.column_count, 3);
    assert_eq!(opened.delimiter, ",");
    assert_eq!(opened.encoding, "UTF-8");
    assert_eq!(opened.newline, "lf");
    assert!(opened.editable);
    assert!(opened.read_only_reason.is_none());
    let index_mem_kb = (opened.row_count as usize * std::mem::size_of::<u64>()) as f64 / 1024.0;
    eprintln!("[M3-T5] 100k CSV open(scan+index) {open_ms:.1} ms, offsets ~{index_mem_kb:.1} KiB");

    let first = store.read_window(&opened.session_id, 0, 2, None, None).unwrap();
    assert_eq!(first.rows[0], vec!["id", "name", "note"]);
    assert_eq!(first.rows[1], vec!["0", "名称0", "00123"]);
    let mid = store.read_window(&opened.session_id, 50_000, 1, Some(0), Some(2)).unwrap();
    assert_eq!(mid.rows[0], vec!["49999", "名称49999"]);
    let tail = store.read_window(&opened.session_id, 100_000, 1, None, None).unwrap();
    assert_eq!(tail.rows[0], vec!["99999", "名称99999", "00123"]);

    let t1 = Instant::now();
    let res = store
        .apply_patches(
            &opened.session_id,
            &[
                patch(1, 1, "甲"),
                patch(50_001, 2, "00007"),
                patch(100_000, 1, "末尾,带逗号"),
            ],
        )
        .unwrap();
    assert_eq!(res.applied, 3);
    let read_after_patch = store.read_window(&opened.session_id, 50_001, 1, None, None).unwrap();
    assert_eq!(read_after_patch.rows[0][2], "00007");

    let out = dir.path().join("saved.csv");
    let saved = store.save_as(&opened.session_id, &out, false).unwrap();
    let save_ms = t1.elapsed().as_secs_f64() * 1000.0;
    eprintln!("[M3-T5] 100k CSV patch+save_as+validate {save_ms:.1} ms");
    assert!(saved.validated);
    assert!(saved.backup_path.is_none());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()).count(), 2);

    let orig = text.as_bytes();
    let new = std::fs::read(&out).unwrap();
    let orig_lines: Vec<&[u8]> = orig.split_inclusive(|b| *b == b'\n').collect();
    let new_lines: Vec<&[u8]> = new.split_inclusive(|b| *b == b'\n').collect();
    assert_eq!(orig_lines.len(), new_lines.len());
    for i in 0..orig_lines.len() {
        match i {
            1 | 50_001 | 100_000 => {
                assert_ne!(orig_lines[i], new_lines[i], "modified row {i} should differ");
            }
            _ => assert_eq!(orig_lines[i], new_lines[i], "unmodified row {i} must be byte-identical"),
        }
    }
    let new_text = String::from_utf8(new.clone()).unwrap();
    assert!(new_text.contains("0,甲,00123\n"));
    assert!(new_text.contains("50000,名称50000,00007\n"));
    assert!(new_text.contains("99999,\"末尾,带逗号\",00123\n"));

    let verify = open_default(&store, &out);
    let last = store.read_window(&verify.session_id, 100_000, 1, None, None).unwrap();
    assert_eq!(last.rows[0], vec!["99999", "末尾,带逗号", "00123"]);
    let mid2 = store.read_window(&verify.session_id, 50_001, 1, None, None).unwrap();
    assert_eq!(mid2.rows[0][2], "00007");
    // 另存为后原会话仍然叠加补丁。
    let session_view = store.read_window(&opened.session_id, 1, 1, None, None).unwrap();
    assert_eq!(session_view.rows[0][1], "甲");
}

#[test]
fn csv_boundaries_quotes_leading_zero_crlf_semicolon_tsv_gbk_bom_and_unmappable() {
    let dir = tempdir().unwrap();
    let store = CsvEditStore::default();

    // 引号内换行 + 前导零 + escaped quote
    let quoted = dir.path().join("quoted.csv");
    std::fs::write(
        &quoted,
        "name,note\n\"张,三\",\"line1\nline2\"\n李四,\"a \"\"b\"\"\"\n00123,x\n",
    )
    .unwrap();
    let o = open_default(&store, &quoted);
    assert_eq!(o.row_count, 4);
    assert_eq!(o.column_count, 2);
    let w = store.read_window(&o.session_id, 1, 2, None, None).unwrap();
    assert_eq!(w.rows[0], vec!["张,三", "line1\nline2"]);
    assert_eq!(w.rows[1], vec!["李四", "a \"b\""]);
    let w3 = store.read_window(&o.session_id, 3, 1, None, None).unwrap();
    assert_eq!(w3.rows[0][0], "00123");
    store.apply_patches(&o.session_id, &[patch(1, 1, "新\n行")]).unwrap();
    let q_out = dir.path().join("quoted-out.csv");
    store.save_as(&o.session_id, &q_out, false).unwrap();
    let o2 = open_default(&store, &q_out);
    assert_eq!(o2.row_count, 4);
    let wq = store.read_window(&o2.session_id, 1, 1, None, None).unwrap();
    assert_eq!(wq.rows[0][1], "新\n行");

    // 分号 + CRLF
    let semi = dir.path().join("semi.csv");
    std::fs::write(&semi, b"a;b\r\n1;2\r\n3;4\r\n").unwrap();
    let os = open_default(&store, &semi);
    assert_eq!(os.delimiter, ";");
    assert!(os.delimiter_detected);
    assert_eq!(os.newline, "crlf");
    assert_eq!(os.column_count, 2);
    store.apply_patches(&os.session_id, &[patch(1, 0, "9")]).unwrap();
    let s_out = dir.path().join("semi-out.csv");
    store.save_as(&os.session_id, &s_out, false).unwrap();
    let sb = std::fs::read(&s_out).unwrap();
    assert_eq!(sb, b"a;b\r\n9;2\r\n3;4\r\n");

    // TSV 固定 \t
    let tsv = dir.path().join("data.tsv");
    std::fs::write(&tsv, b"a\tb\n1\t2\n").unwrap();
    let ot = open_default(&store, &tsv);
    assert_eq!(ot.delimiter, "\t");
    assert!(!ot.delimiter_detected);
    assert_eq!(ot.column_count, 2);

    // GBK / GB18030，无 BOM
    let gbk = dir.path().join("gbk.csv");
    let gbk_src = "名称,值\n中文,00123\n";
    let (enc, _, had) = encoding_rs::GB18030.encode(gbk_src);
    assert!(!had);
    std::fs::write(&gbk, &enc[..]).unwrap();
    let og = open_default(&store, &gbk);
    assert_eq!(og.encoding, "GB18030");
    assert!(!og.bom);
    let gw = store.read_window(&og.session_id, 1, 1, None, None).unwrap();
    assert_eq!(gw.rows[0], vec!["中文", "00123"]);
    store.apply_patches(&og.session_id, &[patch(1, 1, "中文改")]).unwrap();
    let g_out = dir.path().join("gbk-out.csv");
    store.save_as(&og.session_id, &g_out, false).unwrap();
    let g_out_bytes = std::fs::read(&g_out).unwrap();
    let (decoded, _, _) = encoding_rs::GB18030.decode(&g_out_bytes);
    assert_eq!(decoded.as_ref(), "名称,值\n中文,中文改\n");
    // 不可映射 emoji -> ENCODING_ERROR(reason unmappable)，不生成目标
    store.apply_patches(&og.session_id, &[patch(1, 0, "😀")]).unwrap();
    let bad_out = dir.path().join("bad.csv");
    let err = store.save_as(&og.session_id, &bad_out, false).unwrap_err();
    match err {
        AppError::EncodingError { reason, .. } => assert_eq!(reason.as_deref(), Some("unmappable")),
        other => panic!("expected encoding error, got {other:?}"),
    }
    assert!(!bad_out.exists());

    // UTF-8 BOM 保留 + BOM 行的原始字节透传
    let bom = dir.path().join("bom.csv");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(b"h1,h2\nv1,v2\nv3,v4\n");
    std::fs::write(&bom, &bytes).unwrap();
    let ob = open_default(&store, &bom);
    assert_eq!(ob.encoding, "UTF-8");
    assert!(ob.bom);
    store.apply_patches(&ob.session_id, &[patch(2, 1, "V4")]).unwrap();
    let b_out = dir.path().join("bom-out.csv");
    store.save_as(&ob.session_id, &b_out, false).unwrap();
    let bb = std::fs::read(&b_out).unwrap();
    assert_eq!(&bb[..3], &[0xEF, 0xBB, 0xBF]);
    assert_eq!(&bb[3..], b"h1,h2\nv1,v2\nv3,V4\n");

    // 覆盖保存：错误指纹 CONFLICT，正确指纹产生备份并刷新会话
    let backup_root = dir.path().join("appdata");
    let conflict = store.overwrite(&ob.session_id, "deadbeef", &backup_root, "doc-bom").unwrap_err();
    assert!(matches!(conflict, AppError::Conflict { .. }));
    let row = store.overwrite(&ob.session_id, &ob.fingerprint, &backup_root, "doc-bom").unwrap();
    assert!(row.backup_path.is_some());
    assert!(std::path::Path::new(row.backup_path.as_ref().unwrap()).exists());
    let fresh = store.read_window(&ob.session_id, 2, 1, None, None).unwrap();
    assert_eq!(fresh.rows[0][1], "V4");
}

#[test]
fn csv_readonly_and_large_row_threshold_block_patches() {
    let dir = tempdir().unwrap();
    let store = CsvEditStore::default();
    let ro = dir.path().join("ro.csv");
    std::fs::write(&ro, "a,b\n1,2\n").unwrap();
    let mut perms = std::fs::metadata(&ro).unwrap().permissions();
    perms.set_readonly(true);
    std::fs::set_permissions(&ro, perms).unwrap();
    let o = open_default(&store, &ro);
    assert!(!o.editable);
    assert_eq!(o.read_only_reason.as_deref(), Some("attribute"));
    let err = store.apply_patches(&o.session_id, &[patch(1, 0, "x")]).unwrap_err();
    assert!(matches!(err, AppError::ReadOnly { .. }));
    let mut perms = std::fs::metadata(&ro).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    std::fs::set_permissions(&ro, perms).unwrap();

    let large = dir.path().join("million.csv");
    let mut text = String::with_capacity(2_100_000);
    for _ in 0..=1_000_000 {
        text.push_str("a\n");
    }
    std::fs::write(&large, text.as_bytes()).unwrap();
    let t = Instant::now();
    let ol = open_default(&store, &large);
    eprintln!("[M3-T5] 1,000,001 rows soft-threshold scan {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    assert_eq!(ol.row_count, 1_000_001);
    assert!(!ol.editable);
    assert_eq!(ol.read_only_reason.as_deref(), Some("largeFile"));
    let err = store.apply_patches(&ol.session_id, &[patch(0, 0, "b")]).unwrap_err();
    assert!(matches!(err, AppError::ReadOnly { .. }));
    let w = store.read_window(&ol.session_id, 1_000_000, 1, None, None).unwrap();
    assert_eq!(w.rows[0], vec!["a"]);
}

#[test]
fn code_languages_shebang_large_file_and_m2_edit_roundtrip() {
    let dir = tempdir().unwrap();
    for (name, id) in [
        ("a.rs", "rust"),
        ("a.py", "python"),
        ("a.tsx", "tsx"),
        ("a.js", "javascript"),
        ("a.go", "go"),
        ("a.java", "java"),
        ("a.h", "c"),
        ("a.hpp", "cpp"),
        ("a.cs", "csharp"),
        ("a.json", "json"),
        ("a.yml", "yaml"),
        ("a.toml", "toml"),
        ("a.xml", "xml"),
        ("a.html", "html"),
        ("a.css", "css"),
        ("a.scss", "scss"),
        ("a.sh", "bash"),
        ("a.ps1", "powershell"),
        ("a.sql", "sql"),
        ("Dockerfile", "dockerfile"),
        ("Makefile", "makefile"),
    ] {
        let p = dir.path().join(name);
        std::fs::write(&p, "x\n").unwrap();
        let d = code_doc::detect_file(&p).unwrap();
        assert_eq!(d.language.as_deref(), Some(id), "{name}");
        assert!(d.language_name.is_some());
        assert!(d.editable);
        assert!(!d.large_file);
    }
    let shebang = dir.path().join("script");
    std::fs::write(&shebang, "#!/usr/bin/env python3\nprint('hi')\n").unwrap();
    let sd = code_doc::detect_file(&shebang).unwrap();
    assert_eq!(sd.language.as_deref(), Some("python"));
    assert_eq!(sd.line_count, 2);

    // 小代码文件复用 M2：read_text_for_edit -> draft_put -> save_text_document 保留 CRLF + BOM
    let app = dir.path().join("app");
    let code = dir.path().join("small.rs");
    let src = b"\xEF\xBB\xBFfn main() {\r\n    println!(\"hi\");\r\n}\r\n";
    std::fs::write(&code, src).unwrap();
    let opened = read_text_for_edit(&code, "0123456789abcdef0123456789abcdef").unwrap();
    assert_eq!(opened.encoding, "UTF-8");
    assert!(opened.bom);
    assert_eq!(opened.newline, "crlf");
    draft_put(&app, "0123456789abcdef0123456789abcdef", Some(code.to_str().unwrap()), &opened.text, &opened.fingerprint, None, None, None).unwrap();
    let edited = opened.text.replace("hi", "你好");
    let saved = save_text_document(&app, &code, "0123456789abcdef0123456789abcdef", &edited, None, None, &opened.fingerprint, None).unwrap();
    assert!(saved.draft_cleared);
    let bytes = std::fs::read(&code).unwrap();
    assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
    let txt = String::from_utf8(bytes[3..].to_vec()).unwrap();
    assert!(txt.contains("\r\n"));
    assert!(txt.contains("你好"));

    // 超 5 MB 降级只读
    let big = dir.path().join("big.rs");
    std::fs::write(&big, vec![b'a'; code_doc::CODE_SOFT_MAX_BYTES as usize + 1]).unwrap();
    let bd = code_doc::detect_file(&big).unwrap();
    assert!(bd.large_file);
    assert!(!bd.editable);
    assert_eq!(bd.read_only_reason.as_deref(), Some("largeFile"));

    // 超 10 万行降级只读
    let lines = dir.path().join("lines.py");
    std::fs::write(&lines, "x\n".repeat(100_001)).unwrap();
    let ld = code_doc::detect_file(&lines).unwrap();
    assert!(ld.line_count > 100_000);
    assert!(ld.large_file);
    assert!(!ld.editable);
}