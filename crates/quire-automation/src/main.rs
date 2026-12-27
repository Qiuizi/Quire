//! `quire-cli`：与桌面端共用同一套内核的命令行入口。
//!
//! 这是 M0 的验证工具：同一份 `quire-core / quire-md / quire-pdf`，
//! 桌面端能用，命令行也能用。

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use quire_core::{DocumentInfo, DocumentKind};

#[derive(Parser, Debug)]
#[command(name = "quire-cli", version, about = "Quire：把散落的纸页，收成一册")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// 输出文档的元信息（JSON）
    Info { file: PathBuf },
    /// 把 Markdown 渲染为 HTML（输出到 stdout）
    Html { file: PathBuf },
    /// 输出 Markdown 的标题大纲（JSON）
    Outline { file: PathBuf },
    /// 把 PDF 的某一页渲染为 PNG
    Pdf {
        file: PathBuf,
        /// 页码，从 1 开始
        #[arg(long, default_value_t = 1)]
        page: usize,
        /// 相对 72 DPI 的缩放
        #[arg(long, default_value_t = 1.5)]
        scale: f32,
        /// 输出文件
        #[arg(long)]
        out: PathBuf,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("quire-cli: {err}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<(), String> {
    match cli.command {
        Command::Info { file } => {
            let info = document_info(&file)?;
            println!("{}", serde_json::to_string_pretty(&info).unwrap());
            Ok(())
        }
        Command::Html { file } => {
            let text = read_text(&file)?;
            print!("{}", quire_md::render(&text));
            Ok(())
        }
        Command::Outline { file } => {
            let text = read_text(&file)?;
            let outline = quire_md::outline(&text);
            println!("{}", serde_json::to_string_pretty(&outline).unwrap());
            Ok(())
        }
        Command::Pdf {
            file,
            page,
            scale,
            out,
        } => {
            if page == 0 {
                return Err("页码从 1 开始".into());
            }
            let bytes = std::fs::read(&file).map_err(|e| format!("读取失败：{e}"))?;
            let png = quire_pdf::render_page_png(&bytes, page - 1, scale)
                .map_err(|e| format!("渲染失败：{e}"))?;
            if let Some(parent) = out.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
                }
            }
            // Q01：只允许写入「尚不存在」的新文件。
            // `create_new` 由操作系统原子地检查存在性（Windows 下大小写不敏感，
            // 相对别名、硬链接 / 符号链接指向的已存在文件都会命中），不会截断任何已有文件，
            // 包括输入 PDF 本身。先渲染成功再创建输出，失败不会留下空文件。
            let mut file = match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&out)
            {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    return Err(format!("输出文件已存在，拒绝覆盖：{}", out.display()));
                }
                Err(e) => {
                    return Err(format!(
                        "输出文件已存在或无法创建，拒绝覆盖：{}（{e}）",
                        out.display()
                    ));
                }
            };
            if let Err(e) = std::io::Write::write_all(&mut file, &png).and_then(|_| file.sync_all()) {
                drop(file);
                // 只清理本次新建的半成品；不会触碰任何已有文件。
                let _ = std::fs::remove_file(&out);
                return Err(format!("写入失败：{e}"));
            }
            eprintln!("已写入 {}", out.display());
            Ok(())
        }
    }
}

fn read_text(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取失败：{e}"))?;
    // Q08：与桌面端共用同一套编码识别（UTF-8 / UTF-16 BOM / GBK）。
    Ok(quire_md::decode_text(&bytes, None).text)
}

fn document_info(path: &Path) -> Result<DocumentInfo, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("读取失败：{e}"))?;
    let kind = DocumentKind::from_path(path);
    let pages = if kind == DocumentKind::Pdf {
        let bytes = std::fs::read(path).map_err(|e| format!("读取失败：{e}"))?;
        quire_pdf::page_count(&bytes).ok()
    } else {
        None
    };
    Ok(DocumentInfo {
        path: path.display().to_string(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        kind,
        size: meta.len(),
        pages,
        fingerprint: None,
    })
}