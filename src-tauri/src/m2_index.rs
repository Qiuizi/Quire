//! 后台全文索引工作线程：读取文件 → 抽取文本单元 → 写入 IndexDb（失败 / 扫描版记为 failed / skipped）。

use std::sync::Arc;

use quire_pdf::engine::TextSource;
use quire_store::index_db::{
    index_needs_update, replace_document_chunks, set_document_status_without_chunks, IndexDb,
    EXTRACTOR_VERSION,
};
use quire_store::index_queue::{IndexJob, IndexQueue, JobOutcome, WorkerFn};
use quire_store::text_source::{text_units_from_plain, TextUnit};
use quire_store::{fingerprint_hex, identity, Anchor, LibraryDb};

use crate::state::AppCtx;

/// 构造后台队列的 worker 闭包。
pub fn make_worker(ctx: AppCtx, library: Arc<LibraryDb>, index: Arc<IndexDb>) -> WorkerFn {
    Arc::new(move |job: IndexJob| process_job(&ctx, &library, &index, job))
}

fn mark_status(
    index: &IndexDb,
    doc_key: &str,
    hash: &str,
    status: &str,
) -> Result<(), quire_core::AppError> {
    let now = quire_store::now_iso_utc();
    index.with_conn(|conn| {
        set_document_status_without_chunks(
            conn,
            doc_key,
            hash,
            EXTRACTOR_VERSION,
            status,
            &now,
        )
    })
}

fn process_job(ctx: &AppCtx, library: &LibraryDb, index: &IndexDb, job: IndexJob) -> JobOutcome {
    let bytes = match std::fs::read(&job.path) {
        Ok(b) => b,
        Err(e) => {
            // 读取失败：用真相库里的哈希写 failed（下次启动会自动重试 failed）。
            let hash = library
                .with_conn(|conn| identity::find_document(conn, &job.doc_key))
                .ok()
                .flatten()
                .map(|d| d.blake3_hash)
                .unwrap_or_default();
            let _ = mark_status(index, &job.doc_key, &hash, "failed");
            return JobOutcome::failed(&job.doc_key, format!("读取文件失败：{e}"));
        }
    };
    let hash = fingerprint_hex(&bytes);
    let units = match build_units_for_index(ctx, &job.kind, &bytes) {
        Ok(units) => units,
        Err(msg) => {
            let _ = mark_status(index, &job.doc_key, &hash, "failed");
            return JobOutcome::failed(&job.doc_key, msg);
        }
    };
    let has_text = units.iter().any(|u| !u.body.trim().is_empty());
    let now = quire_store::now_iso_utc();
    if !has_text {
        let result = index.with_conn(|conn| {
            set_document_status_without_chunks(
                conn,
                &job.doc_key,
                &hash,
                EXTRACTOR_VERSION,
                "skipped",
                &now,
            )
        });
        return match result {
            Ok(()) => JobOutcome::skipped(&job.doc_key, "没有可检索文本（扫描版 / 空文档 / 暂未接入的格式）"),
            Err(e) => JobOutcome::failed(&job.doc_key, e.to_string()),
        };
    }
    match index.with_conn(|conn| {
        replace_document_chunks(
            conn,
            &job.doc_key,
            &hash,
            EXTRACTOR_VERSION,
            &units,
            &now,
        )
    }) {
        Ok(()) => JobOutcome::indexed(&job.doc_key),
        Err(e) => {
            let _ = mark_status(index, &job.doc_key, &hash, "failed");
            JobOutcome::failed(&job.doc_key, e.to_string())
        }
    }
}

/// 按文档类型抽取可检索文本单元（PDF 按页，MD/TXT 按段落，DOCX/PPTX/XLSX 走 quire-office-meta）。
pub fn build_units_for_index(
    ctx: &AppCtx,
    kind: &str,
    bytes: &[u8],
) -> Result<Vec<TextUnit>, String> {
    match kind {
        "markdown" | "text" => {
            let decoded = quire_core::decode_text(bytes);
            Ok(text_units_from_plain(kind, &decoded.text))
        }
        "pdf" => {
            let boxed = ctx
                .pdf_engine
                .open_shared(Arc::new(bytes.to_vec()), None)
                .map_err(|e| format!("PDF 解析失败：{e}"))?;
            let page_count = boxed.info().page_count;
            let mut units = Vec::with_capacity(page_count as usize);
            for p in 0..page_count {
                let layer = boxed
                    .page_text(p)
                    .map_err(|e| format!("PDF 第 {} 页文字层失败：{e}", p + 1))?;
                let page_only = matches!(layer.source, TextSource::LopdfFallback)
                    || layer.spans.is_empty();
                let char_len = layer.plain_text.chars().count() as u32;
                let locator = serde_json::to_value(Anchor::Pdf {
                    page: p + 1,
                    rects: Vec::new(),
                    text_start: Some(0),
                    text_end: Some(char_len),
                    rotation: Some(0),
                })
                .unwrap_or(serde_json::Value::Null);
                units.push(TextUnit {
                    unit_kind: "page".to_string(),
                    unit_index: p,
                    locator,
                    body: layer.plain_text,
                    page_only,
                });
            }
            Ok(units)
        }
        "docx" | "pptx" | "xlsx" => quire_store::text_source::text_units_from_office(kind, bytes)
            .map_err(|e| e.to_string()),
        "epub" => quire_store::text_source::text_units_from_epub(bytes)
            .map_err(|e| e.to_string()),
        "csv" => quire_store::csv_doc::text_units_from_csv(bytes).map_err(|e| e.to_string()),
        "code" => {
            let decoded = quire_core::decode_text(bytes);
            Ok(text_units_from_plain("text", &decoded.text))
        }
        _ => Ok(Vec::new()),
    }
}

/// 把所有索引过期 / 缺失 / 上次失败的文档排入队列。
pub fn enqueue_all_pending(
    queue: &IndexQueue,
    library: &LibraryDb,
    index: &IndexDb,
    priority_doc: Option<&str>,
) -> usize {
    let Ok(docs) = library.with_conn(|conn| identity::list_documents(conn)) else {
        return 0;
    };
    let mut queued = 0usize;
    for doc in docs {
        if !needs_update(index, &doc.doc_key, &doc.blake3_hash) {
            continue;
        }
        if queue.enqueue(IndexJob {
            doc_key: doc.doc_key.clone(),
            path: doc.canonical_path,
            kind: doc.kind,
            priority: priority_doc == Some(doc.doc_key.as_str()),
        }) {
            queued += 1;
        }
    }
    queued
}

fn needs_update(index: &IndexDb, doc_key: &str, hash: &str) -> bool {
    index
        .with_conn(|conn| index_needs_update(conn, doc_key, hash, EXTRACTOR_VERSION))
        .unwrap_or(false)
}

/// 文档打开并解析出 docKey 后：若索引过期，则把当前阅读文档插队优先索引。
pub fn enqueue_current_doc(
    queue: &IndexQueue,
    index: &IndexDb,
    doc_key: &str,
    canonical_path: &str,
    kind: &str,
    hash: &str,
) {
    if needs_update(index, doc_key, hash) {
        queue.enqueue(IndexJob {
            doc_key: doc_key.to_string(),
            path: canonical_path.to_string(),
            kind: kind.to_string(),
            priority: true,
        });
    }
}