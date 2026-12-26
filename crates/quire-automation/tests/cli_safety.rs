//! Q01 回归：`quire-cli pdf --out` 必须保护已存在的输出文件（包括输入本身）。
//!
//! 这些测试只操作每个用例自建的临时目录，不接触仓库样本或用户文件。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU32, Ordering};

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
            "quire-cli-test-{tag}-{}-{n}-{nanos}",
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

/// 手搓的最小单页 PDF（Helvetica 写一行 "Hello Quire"）。
fn minimal_pdf() -> Vec<u8> {
    let content = "BT /F1 24 Tf 20 40 Td (Hello Quire) Tj ET";
    let objects: Vec<String> = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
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

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_quire-cli"))
}

fn run_pdf_in(cwd: &Path, input: &str, out: &str) -> Output {
    cli()
        .current_dir(cwd)
        .args(["pdf", input, "--page", "1", "--out", out])
        .output()
        .expect("spawn quire-cli")
}

fn assert_rejected(out: &Output, what: &str) {
    assert!(
        !out.status.success(),
        "{what}: 应拒绝覆盖并返回非零退出码，实际 exit={:?} stderr={}",
        out.status.code(),
        String::from_utf8_lossy(&out.stderr)
    );
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("已存在") || stderr.contains("拒绝覆盖"),
        "{what}: 错误信息应说明输出已存在，实际 stderr={stderr}"
    );
}

fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

#[test]
fn new_output_is_written_as_valid_png() {
    let dir = TempDir::new("new-png");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let out_path = dir.path().join("out.png");

    let out = run_pdf_in(dir.path(), "input.pdf", "out.png");
    assert!(
        out.status.success(),
        "正常新路径导出应成功: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let bytes = fs::read(&out_path).expect("输出文件应存在");
    assert!(is_png(&bytes), "输出应为有效 PNG");
    assert!(bytes.len() > 64, "PNG 不应为空壳");
}

#[test]
fn refuses_same_path_as_input() {
    let dir = TempDir::new("same-path");
    let input = dir.path().join("memo.pdf");
    let original = minimal_pdf();
    fs::write(&input, &original).unwrap();

    let out = run_pdf_in(dir.path(), "memo.pdf", "memo.pdf");
    assert_rejected(&out, "同路径输出");
    let after = fs::read(&input).unwrap();
    assert_eq!(after, original, "输入 PDF 的字节必须保持不变");
    assert!(after.starts_with(b"%PDF-"), "原件头不应被改成 PNG");
}

#[test]
fn refuses_relative_alias_of_input() {
    let dir = TempDir::new("relative-alias");
    let sub = dir.path().join("sub");
    fs::create_dir_all(&sub).unwrap();
    let input = dir.path().join("memo.pdf");
    let original = minimal_pdf();
    fs::write(&input, &original).unwrap();

    // ./sub/../memo.pdf 与 memo.pdf 指向同一文件，只是写法不同。
    let out = run_pdf_in(dir.path(), "memo.pdf", "./sub/../memo.pdf");
    assert_rejected(&out, "相对路径别名");
    assert_eq!(fs::read(&input).unwrap(), original, "原件不得被改写");
}

#[test]
fn refuses_absolute_alias_of_input() {
    let dir = TempDir::new("absolute-alias");
    let input = dir.path().join("memo.pdf");
    let original = minimal_pdf();
    fs::write(&input, &original).unwrap();
    let alias = dir.path().join(".").join("memo.pdf");

    let out = cli()
        .args(["pdf", input.to_str().unwrap(), "--page", "1", "--out", alias.to_str().unwrap()])
        .output()
        .unwrap();
    assert_rejected(&out, "绝对路径别名");
    assert_eq!(fs::read(&input).unwrap(), original);
}

#[test]
fn refuses_existing_output_file() {
    let dir = TempDir::new("existing-out");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let existing = dir.path().join("keep.png");
    fs::write(&existing, b"do not touch").unwrap();

    let out = run_pdf_in(dir.path(), "input.pdf", "keep.png");
    assert_rejected(&out, "已存在的输出文件");
    assert_eq!(fs::read(&existing).unwrap(), b"do not touch");
}

#[cfg(windows)]
#[test]
fn refuses_case_variant_of_existing_output() {
    let dir = TempDir::new("case-variant");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let existing = dir.path().join("Merged.PDF");
    let original = minimal_pdf();
    fs::write(&existing, &original).unwrap();

    // Windows 大小写不敏感：merged.pdf 与 Merged.PDF 是同一个文件。
    let out = run_pdf_in(dir.path(), "input.pdf", "merged.pdf");
    assert_rejected(&out, "大小写变体");
    assert_eq!(fs::read(&existing).unwrap(), original, "原文件不得被改写");
}

#[cfg(windows)]
#[test]
fn refuses_hard_link_to_existing_file() {
    let dir = TempDir::new("hardlink-out");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let protected = dir.path().join("protected.pdf");
    let original = minimal_pdf();
    fs::write(&protected, &original).unwrap();
    let link = dir.path().join("alias.png");
    fs::hard_link(&protected, &link).expect("创建硬链接");

    let out = run_pdf_in(dir.path(), "input.pdf", "alias.png");
    assert_rejected(&out, "已有硬链接路径");
    assert_eq!(fs::read(&protected).unwrap(), original, "链接目标不得被改写");
    assert_eq!(fs::read(&link).unwrap(), original);
}

#[cfg(unix)]
#[test]
fn refuses_symlink_to_existing_file() {
    use std::os::unix::fs::symlink;
    let dir = TempDir::new("symlink-out");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let protected = dir.path().join("protected.pdf");
    let original = minimal_pdf();
    fs::write(&protected, &original).unwrap();
    let link = dir.path().join("alias.png");
    symlink(&protected, &link).unwrap();

    let out = run_pdf_in(dir.path(), "input.pdf", "alias.png");
    assert_rejected(&out, "已有符号链接路径");
    assert_eq!(fs::read(&protected).unwrap(), original);
}

#[test]
fn refuses_existing_directory_as_output() {
    let dir = TempDir::new("out-dir");
    let input = dir.path().join("input.pdf");
    fs::write(&input, minimal_pdf()).unwrap();
    let out_dir = dir.path().join("folder.png");
    fs::create_dir_all(&out_dir).unwrap();

    let out = run_pdf_in(dir.path(), "input.pdf", "folder.png");
    assert!(!out.status.success(), "输出是目录时应失败");
    assert!(out_dir.is_dir(), "目录不应被破坏");
}

#[test]
fn failed_render_leaves_no_output_file() {
    let dir = TempDir::new("bad-input");
    let input = dir.path().join("broken.pdf");
    fs::write(&input, b"not a pdf at all").unwrap();
    let out_path = dir.path().join("out.png");

    let out = run_pdf_in(dir.path(), "broken.pdf", "out.png");
    assert!(!out.status.success(), "渲染失败应返回非零");
    assert!(!out_path.exists(), "渲染失败不应留下空输出文件");
}