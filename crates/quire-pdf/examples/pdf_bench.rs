//! M1-T5 纯 Rust PDF 压测命令行示例。
//!
//! 不经过 Tauri，直接调用 `PdfEngine` / `PdfDoc` / `RenderPool`。
//!
//! 用法：
//! ```text
//! cargo run -p quire-pdf --release --example pdf_bench -- \
//!   --samples <样本目录> --labels <标注目录> \
//!   --out <报告目录>/quire-pdf-bench.json --markdown <报告目录>/quire-pdf-bench.md
//! ```

#[path = "../tests/bench_support/mod.rs"]
mod bench_support;

use std::path::PathBuf;
use std::process::ExitCode;

use bench_support::{render_markdown, run_bench, BenchOptions};
use quire_core::QuireLimits;

struct Args {
    samples: PathBuf,
    labels: Option<PathBuf>,
    out: Option<PathBuf>,
    markdown: Option<PathBuf>,
    max_samples: Option<usize>,
    help: bool,
}

const USAGE: &str = "用法: pdf_bench --samples <样本目录> [--labels <标注目录>] [--out <报告.json>] [--markdown <报告.md>] [--max-samples N]";

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        samples: PathBuf::from("assets/bench/samples"),
        labels: None,
        out: None,
        markdown: None,
        max_samples: None,
        help: false,
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        let mut next_value = |name: &str| -> Result<String, String> {
            iter.next()
                .ok_or_else(|| format!("参数 {name} 缺少取值\n{USAGE}"))
        };
        match arg.as_str() {
            "--samples" => args.samples = PathBuf::from(next_value("--samples")?),
            "--labels" => args.labels = Some(PathBuf::from(next_value("--labels")?)),
            "--out" => args.out = Some(PathBuf::from(next_value("--out")?)),
            "--markdown" => args.markdown = Some(PathBuf::from(next_value("--markdown")?)),
            "--max-samples" => {
                let value = next_value("--max-samples")?;
                args.max_samples = Some(
                    value
                        .parse::<usize>()
                        .map_err(|_| format!("--max-samples 需要正整数，收到 {value}"))?,
                );
            }
            "-h" | "--help" => args.help = true,
            other => return Err(format!("未知参数 {other}\n{USAGE}")),
        }
    }
    Ok(args)
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    if args.help {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    if !args.samples.is_dir() {
        eprintln!(
            "样本目录不存在：{}\n请按 crates/quire-pdf/tests/fixtures/pdf-bench/README.md 准备样本，或用 --samples 指定目录。",
            args.samples.display()
        );
        return ExitCode::from(2);
    }
    let mut options = BenchOptions::new(&args.samples);
    options.labels_dir = args.labels;
    options.max_samples = args.max_samples;
    options.limits = QuireLimits::default();

    let report = match run_bench(&options) {
        Ok(report) => report,
        Err(message) => {
            eprintln!("压测失败：{message}");
            return ExitCode::from(1);
        }
    };

    let json = match serde_json::to_string_pretty(&report) {
        Ok(json) => json,
        Err(err) => {
            eprintln!("序列化报告失败：{err}");
            return ExitCode::from(1);
        }
    };
    if let Some(out) = &args.out {
        if let Some(parent) = out.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        if let Err(err) = std::fs::write(out, &json) {
            eprintln!("写入 JSON 报告失败（{}）：{err}", out.display());
            return ExitCode::from(1);
        }
    }
    let markdown = render_markdown(&report);
    if let Some(md_path) = &args.markdown {
        if let Some(parent) = md_path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        if let Err(err) = std::fs::write(md_path, &markdown) {
            eprintln!("写入 Markdown 报告失败（{}）：{err}", md_path.display());
            return ExitCode::from(1);
        }
    }

    println!(
        "样本 {} 个（成功 {}，预期错误 {}）；覆盖 {:?}；缺失 {:?}",
        report.summary.sample_count,
        report.summary.ok_sample_count,
        report.summary.expected_error_sample_count,
        report.covered_categories,
        report.missing_categories
    );
    if let (Some(p50), Some(p95)) = (
        report.summary.first_screen_p50_ms,
        report.summary.first_screen_p95_ms,
    ) {
        println!("首屏耗时 p50={p50:.2}ms p95={p95:.2}ms");
    }
    println!("总体结论：{}", report.overall.conclusion.as_str());
    for reason in &report.overall.reasons {
        println!("  - {reason}");
    }
    if let Some(out) = &args.out {
        println!("JSON 报告：{}", out.display());
    }
    if let Some(md) = &args.markdown {
        println!("Markdown 报告：{}", md.display());
    }
    ExitCode::SUCCESS
}