//! M2-T2 Tauri 层验收：后台索引 → library_search / status / rebuild / recent / 取消，
//! 以及文档内检索（MD/TXT 文本锚点 + PDF 页码 / 归一化矩形）。

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use quire_core::QuireLimits;

use crate::commands_m2_search;
use crate::commands_m2_store;
use crate::commands_v2::{self, OpenedDocument};
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

fn ctx() -> AppCtx {
    let mut limits = QuireLimits::default();
    limits.render_threads = 2;
    AppState::new(limits).ctx()
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m2-search-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

fn assemble(version: &str, objects: &[String]) -> Vec<u8> {
    let mut pdf = format!("%PDF-{version}\n");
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

fn stream_obj(content: &str) -> String {
    format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content)
}

fn text_pdf(text: &str) -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
            stream_obj(&format!("BT /F1 16 Tf 12 40 Td ({text}) Tj ET")),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ],
    )
}

fn open_doc(ctx: &AppCtx, path: &str) -> OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-1".to_string(),
        ))
        .unwrap()
}

fn resolve_doc(ctx: &AppCtx, m2: &Arc<M2Backend>, opened: &OpenedDocument) -> commands_m2_store::DocumentIdentity {
    runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap()
}

#[test]
fn background_index_and_library_search_modes() {
    let dir = temp_dir("library");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());

    let p1 = write_file(
        &dir,
        "论文.md",
        "# 第一章 方法\n\n本文讨论全文检索与中文分词，以及算法设计。\n".as_bytes(),
    );
    let p2 = write_file(
        &dir,
        "笔记.md",
        "Quire 阅读器的手记，提到全文检索与阅读体验。".as_bytes(),
    );
    let o1 = open_doc(&ctx, &p1);
    let o2 = open_doc(&ctx, &p2);
    let id1 = resolve_doc(&ctx, &m2, &o1);
    let id2 = resolve_doc(&ctx, &m2, &o2);
    assert_eq!(id1.kind, "markdown");
    assert_eq!(id2.kind, "markdown");
    assert!(m2.queue.wait_idle(Duration::from_secs(10)), "后台索引应在 10s 内完成");

    let rt = runtime();
    let status = rt.block_on(commands_m2_search::library_index_status_impl(m2.clone())).unwrap();
    assert_eq!(status.state, "ready");
    assert_eq!(status.indexed_docs, 2);
    assert_eq!(status.pending_docs, 0);
    assert_eq!(status.failed_docs, 0);
    assert_eq!(status.skipped_docs, 0);

    // 全文检索：中文 4 字 trigram（两篇都命中）。
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "全文检索".into(),
            None,
            None,
            "req-1".into(),
        ))
        .unwrap();
    assert_eq!(res.request_id, "req-1");
    assert!(res.documents.is_empty(), "标题不含搜索词");
    assert_eq!(res.fulltext.len(), 2);
    assert_eq!(res.index_state, "ready");
    assert!(!res.truncated && !res.cancelled);
    let hit_md = res.fulltext.iter().find(|h| h.doc_key == id1.doc_key).unwrap();
    let snippet_chars: Vec<char> = hit_md.snippet.chars().collect();
    let matched: String = snippet_chars[hit_md.match_start..hit_md.match_start + hit_md.match_length]
        .iter()
        .collect();
    assert_eq!(matched, "全文检索");
    assert_eq!(hit_md.location_label, "第一章 方法");
    assert_eq!(hit_md.kind, "markdown");
    match hit_md.locator.as_ref().unwrap() {
        quire_store::Anchor::Text { char_start, char_end, .. } => {
            let text = "# 第一章 方法\n\n本文讨论全文检索与中文分词，以及算法设计。\n";
            // 全文命中返回所在段落的文本锚点（段落起点）。
            let chunk_start = text[..text.find("本文讨论").unwrap()].chars().count() as u32;
            assert_eq!(*char_start, Some(chunk_start));
            assert_eq!(*char_end, Some(chunk_start + "本文讨论全文检索与中文分词，以及算法设计。".chars().count() as u32));
        }
        other => panic!("unexpected locator {other:?}"),
    }

    // 2 字中文 bigram。
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "算法".into(),
            Some("fulltext".into()),
            None,
            "req-2".into(),
        ))
        .unwrap();
    assert_eq!(res.fulltext.len(), 1);
    assert_eq!(res.fulltext[0].doc_key, id1.doc_key);

    // 标题 / 路径命中（documents 范围）。
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "论文".into(),
            Some("documents".into()),
            None,
            "req-3".into(),
        ))
        .unwrap();
    assert_eq!(res.documents.len(), 1);
    assert_eq!(res.documents[0].doc_key, id1.doc_key);
    assert!(res.fulltext.is_empty());
    assert_eq!(res.documents[0].title, "论文");

    // 非法 scope → INVALID_ARGUMENT。
    let err = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "x".into(),
            Some("bogus".into()),
            None,
            "req-4".into(),
        ))
        .unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);

    // 最近文档与重建索引。
    let recent = rt.block_on(commands_m2_search::library_recent_impl(m2.clone(), Some(10))).unwrap();
    assert_eq!(recent.len(), 2);
    let rebuilt = rt.block_on(commands_m2_search::library_index_rebuild_impl(m2.clone())).unwrap();
    assert!(rebuilt.queued);
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));
    let status = rt.block_on(commands_m2_search::library_index_status_impl(m2.clone())).unwrap();
    assert_eq!((status.state.as_str(), status.indexed_docs), ("ready", 2));

    // 取消注册表：未知 requestId 返回 false；已注册的置位后查询返回 cancelled。
    assert!(!rt
        .block_on(commands_m2_search::library_search_cancel_impl(m2.clone(), "nope".into()))
        .unwrap());
    let flag = m2.cancels.register("manual");
    assert!(rt
        .block_on(commands_m2_search::library_search_cancel_impl(m2.clone(), "manual".into()))
        .unwrap());
    assert!(flag.load(std::sync::atomic::Ordering::SeqCst));
    m2.cancels.remove("manual");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_indexing_skip_and_content_change_reindex() {
    let dir = temp_dir("pdf");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());
    let rt = runtime();

    let pdf_path = write_file(&dir, "报告.pdf", &text_pdf("Alpha search beta gamma"));
    let opened = open_doc(&ctx, &pdf_path);
    let id = resolve_doc(&ctx, &m2, &opened);
    assert_eq!(id.kind, "pdf");
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "search".into(),
            Some("fulltext".into()),
            None,
            "pdf-1".into(),
        ))
        .unwrap();
    assert_eq!(res.fulltext.len(), 1);
    assert_eq!(res.fulltext[0].doc_key, id.doc_key);
    assert_eq!(res.fulltext[0].location_label, "第 1 页");
    assert!(matches!(res.fulltext[0].locator, Some(quire_store::Anchor::Pdf { page: 1, .. })));

    // 无文本层的 PDF → skipped。
    let blank = write_file(&dir, "扫描件.pdf", &text_pdf(""));
    let opened_blank = open_doc(&ctx, &blank);
    let id_blank = resolve_doc(&ctx, &m2, &opened_blank);
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));
    let status = rt.block_on(commands_m2_search::library_index_status_impl(m2.clone())).unwrap();
    assert_eq!(status.skipped_docs, 1, "空文本层 PDF 记为 skipped");

    // Markdown 内容变化 → 重新打开后自动重新索引，旧词不再命中。
    let md_path = write_file(&dir, "变化.md", "第一版包含独特词汇：琥珀纹样。".as_bytes());
    let o1 = open_doc(&ctx, &md_path);
    let id_md = resolve_doc(&ctx, &m2, &o1);
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));
    let res = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "琥珀纹样".into(),
            Some("fulltext".into()),
            None,
            "md-1".into(),
        ))
        .unwrap();
    assert_eq!(res.fulltext.len(), 1);

    std::fs::write(&md_path, "第二版完全改写：青瓷釉色。".as_bytes()).unwrap();
    let o2 = open_doc(&ctx, &md_path);
    let id_md2 = resolve_doc(&ctx, &m2, &o2);
    assert_eq!(id_md2.doc_key, id_md.doc_key);
    assert!(m2.queue.wait_idle(Duration::from_secs(10)));
    let old = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "琥珀纹样".into(),
            Some("fulltext".into()),
            None,
            "md-2".into(),
        ))
        .unwrap();
    assert!(old.fulltext.is_empty(), "旧内容索引已替换");
    let new = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "青瓷釉色".into(),
            Some("fulltext".into()),
            None,
            "md-3".into(),
        ))
        .unwrap();
    assert_eq!(new.fulltext.len(), 1);
    assert_eq!(new.fulltext[0].doc_key, id_md.doc_key);
    let _ = id_blank;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn document_search_markdown_and_pdf() {
    let dir = temp_dir("docsearch");
    let ctx = ctx();
    let m2 = Arc::new(M2Backend::open(dir.join("data")).unwrap());
    let rt = runtime();

    // Markdown / TXT：多次命中、大小写、整词、limit 截断、ratio、文本锚点。
    let text = "第一段：Quire 是一个阅读器，Quire 支持检索。\n\n第二段：cat category cat. 检索再次出现。";
    let md_path = write_file(&dir, "长文.md", text.as_bytes());
    let opened = open_doc(&ctx, &md_path);
    let res = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "检索".into(),
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(res.hits.len(), 2);
    assert!(res.page_only_pages.is_empty());
    let start0 = text[..text.find("检索").unwrap()].chars().count() as u32;
    match res.hits[0].locator.as_ref().unwrap() {
        quire_store::Anchor::Text { char_start, char_end, line_start, .. } => {
            assert_eq!(*char_start, Some(start0));
            assert_eq!(*char_end, Some(start0 + 2));
            assert_eq!(*line_start, 1);
        }
        other => panic!("unexpected locator {other:?}"),
    }
    assert!(res.hits[0].ratio < res.hits[1].ratio);
    assert!(res.hits[1].ratio <= 1.0);
    let snippet: String = res.hits[0]
        .snippet
        .chars()
        .skip(res.hits[0].match_start)
        .take(res.hits[0].match_length)
        .collect();
    assert_eq!(snippet, "检索");

    // limit 截断。
    let res = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "检索".into(),
            None,
            None,
            Some(1),
        ))
        .unwrap();
    assert_eq!(res.hits.len(), 1);
    assert!(res.truncated);

    // 大小写敏感。
    let cs = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "QUIRE".into(),
            Some(true),
            None,
            None,
        ))
        .unwrap();
    assert!(cs.hits.is_empty());
    let ci = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "QUIRE".into(),
            Some(false),
            None,
            None,
        ))
        .unwrap();
    assert_eq!(ci.hits.len(), 2);

    // 整词（英文）。
    let ww = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "cat".into(),
            None,
            Some(true),
            None,
        ))
        .unwrap();
    assert_eq!(ww.hits.len(), 2);

    // 空查询 → INVALID_ARGUMENT。
    let err = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened.doc_id,
            opened.rev,
            "   ".into(),
            None,
            None,
            None,
        ))
        .unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);

    // PDF：页码与归一化矩形定位。
    let pdf_path = write_file(&dir, "paper.pdf", &text_pdf("Alpha search beta search gamma"));
    let opened_pdf = open_doc(&ctx, &pdf_path);
    let res = rt
        .block_on(commands_m2_search::document_search_impl(
            ctx.clone(),
            opened_pdf.doc_id,
            opened_pdf.rev,
            "search".into(),
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(res.hits.len(), 2);
    assert!(res.page_only_pages.is_empty());
    match res.hits[0].locator.as_ref().unwrap() {
        quire_store::Anchor::Pdf { page, rects, text_start, text_end, rotation } => {
            assert_eq!(*page, 1);
            assert_eq!(*rotation, Some(0));
            assert!(text_end.unwrap() > text_start.unwrap());
            assert!(!rects.is_empty(), "字形层应有归一化矩形");
            for r in rects {
                for v in r {
                    assert!((0.0..=1.0).contains(v), "矩形值归一化: {r:?}");
                }
            }
        }
        other => panic!("unexpected locator {other:?}"),
    }
    assert!(res.hits[0].ratio < res.hits[1].ratio);
    let _ = m2;
    let _ = std::fs::remove_dir_all(&dir);
}