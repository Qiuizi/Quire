//! M2-T2 验收测试：FTS5 表结构、中文 / 英文 / 混合查询路由、替换去重、
//! 索引损坏重建、并发 1 队列与当前文档优先。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use quire_store::index_db::{
    clear_index, index_counts, index_needs_update, list_all_chunks, load_chunks_by_ids,
    query_chunk_ids, replace_document_chunks, set_document_status_without_chunks, IndexDb,
    EXTRACTOR_VERSION, INDEX_SCHEMA_VERSION,
};
use quire_store::index_queue::{IndexJob, IndexQueue, JobOutcome, JobStatus};
use quire_store::query_router::route_query;
use quire_store::text_source::{text_units_from_plain, TextUnit};

fn unit(kind: &str, idx: u32, body: &str) -> TextUnit {
    TextUnit {
        unit_kind: kind.to_string(),
        unit_index: idx,
        locator: serde_json::json!({"kind":"pdf","page":idx+1,"rects":[]}),
        body: body.to_string(),
        page_only: false,
    }
}

fn doc_units(text: &str) -> Vec<TextUnit> {
    text_units_from_plain("text", text)
        .into_iter()
        .enumerate()
        .map(|(i, mut u)| {
            u.unit_kind = "page".into();
            u.unit_index = i as u32;
            u
        })
        .collect()
}

fn search(index: &mut rusqlite::Connection, q: &str) -> Vec<String> {
    let clauses = route_query(q).unwrap();
    let ids = query_chunk_ids(index, &clauses).unwrap();
    load_chunks_by_ids(index, &ids)
        .unwrap()
        .into_iter()
        .map(|c| c.body)
        .collect()
}

#[test]
fn fts5_tables_and_chinese_search_modes() {
    let db = IndexDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        // 确认 FTS5 虚拟表与 trigram tokenizer 可用。
        let sql: String = conn
            .query_row("SELECT sql FROM sqlite_master WHERE name = 'fts_tri'", [], |r| r.get(0))
            .unwrap();
        assert!(sql.contains("trigram"), "{sql}");
        let sql: String = conn
            .query_row("SELECT sql FROM sqlite_master WHERE name = 'fts_cjk'", [], |r| r.get(0))
            .unwrap();
        assert!(sql.contains("fts5"), "{sql}");

        replace_document_chunks(
            conn,
            "doc-a",
            "h-a",
            EXTRACTOR_VERSION,
            &doc_units("Quire 是一个文档阅读器，支持全文检索与中文分词。Rust engine 很快。"),
            "2026-12-28T05:00:00.000Z",
        )
        .unwrap();
        replace_document_chunks(
            conn,
            "doc-b",
            "h-b",
            EXTRACTOR_VERSION,
            &doc_units("另一篇讲算法的文档，提到全文检索与图结构。PDF 阅读体验。"),
            "2026-12-28T05:00:00.000Z",
        )
        .unwrap();

        // ≥3 字中文 → trigram 子串命中两篇。
        assert_eq!(search(conn, "全文检索").len(), 2);
        // 2 字中文 → bigram。
        let hits = search(conn, "算法");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].contains("算法"));
        // 1 字中文 → 单字。
        let hits = search(conn, "图");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].contains("图"));
        // 英文 ≥3 字符 → trigram，大小写不敏感。
        assert_eq!(search(conn, "ENGINE").len(), 1);
        // 英文 1–2 字符 → fts_cjk 整词 "ai"？文档里没有 ai，用 "pdf" 验证短词没有误中。
        assert_eq!(search(conn, "ru").len(), 0, "ru 不是整词");
        // 混合查询求交集：只有 doc-b 同时含 PDF 与 阅读。
        let hits = search(conn, "PDF 阅读");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].contains("PDF 阅读"));
        // 无结果。
        assert!(search(conn, "不存在的词").is_empty());
        Ok(())
    })
    .unwrap();
}

#[test]
fn replacing_chunks_removes_stale_terms() {
    let db = IndexDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        replace_document_chunks(conn, "doc", "h1", EXTRACTOR_VERSION, &doc_units("旧版本里的独特词汇：饕餮纹样"), "t1").unwrap();
        assert_eq!(search(conn, "饕餮").len(), 1);
        replace_document_chunks(conn, "doc", "h2", EXTRACTOR_VERSION, &doc_units("新版本内容完全更换"), "t2").unwrap();
        assert!(search(conn, "饕餮").is_empty(), "旧 chunk 与 FTS 行必须一起删除");
        assert_eq!(search(conn, "新版本").len(), 1);
        // 重复索引同一内容不会产生重复 chunk。
        replace_document_chunks(conn, "doc", "h2", EXTRACTOR_VERSION, &doc_units("新版本内容完全更换"), "t3").unwrap();
        assert_eq!(search(conn, "新版本").len(), 1);
        assert_eq!(list_all_chunks(conn).unwrap().len(), 1);
        let counts = index_counts(conn).unwrap();
        assert_eq!((counts.indexed, counts.failed, counts.skipped, counts.total), (1, 0, 0, 1));
        Ok(())
    })
    .unwrap();
}

#[test]
fn index_state_tracks_hash_and_extractor_version() {
    let db = IndexDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        assert!(index_needs_update(conn, "doc", "h1", EXTRACTOR_VERSION).unwrap());
        replace_document_chunks(conn, "doc", "h1", EXTRACTOR_VERSION, &doc_units("内容"), "t1").unwrap();
        assert!(!index_needs_update(conn, "doc", "h1", EXTRACTOR_VERSION).unwrap());
        assert!(index_needs_update(conn, "doc", "h2", EXTRACTOR_VERSION).unwrap(), "哈希变化需重建");
        assert!(index_needs_update(conn, "doc", "h1", EXTRACTOR_VERSION + 1).unwrap(), "抽取器版本变化需重建");

        set_document_status_without_chunks(conn, "doc2", "hx", EXTRACTOR_VERSION, "failed", "t2").unwrap();
        let counts = index_counts(conn).unwrap();
        assert_eq!((counts.indexed, counts.failed, counts.total), (1, 1, 2));

        // 空 units → skipped 且不保留旧 chunk。
        replace_document_chunks(conn, "doc", "h1", EXTRACTOR_VERSION, &[], "t3").unwrap();
        let counts = index_counts(conn).unwrap();
        assert_eq!(counts.skipped, 1);
        assert_eq!(counts.indexed, 0);
        assert!(list_all_chunks(conn).unwrap().is_empty());

        clear_index(conn).unwrap();
        assert_eq!(index_counts(conn).unwrap().total, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn corrupt_or_outdated_index_file_is_rebuilt_without_touching_truth_db() {
    let dir = tempfile::tempdir().unwrap();
    let index_path = dir.path().join("quire-index.sqlite");
    // 1) 损坏文件（非 SQLite 内容）。
    std::fs::write(&index_path, b"this is not a sqlite database at all").unwrap();
    let db = IndexDb::open(&index_path).unwrap();
    db.with_conn(|conn| {
        let v: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, INDEX_SCHEMA_VERSION);
        replace_document_chunks(conn, "doc", "h", EXTRACTOR_VERSION, &doc_units("可重建索引"), "t").unwrap();
        Ok(())
    })
    .unwrap();
    drop(db);

    // 2) 版本不匹配 → 重建空索引表。
    {
        let conn = rusqlite::Connection::open(&index_path).unwrap();
        conn.pragma_update(None, "user_version", 99).unwrap();
    }
    let db = IndexDb::open(&index_path).unwrap();
    db.with_conn(|conn| {
        assert!(list_all_chunks(conn).unwrap().is_empty(), "版本不匹配后索引清空待重建");
        let v: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, INDEX_SCHEMA_VERSION);
        Ok(())
    })
    .unwrap();
}

#[test]
fn queue_is_serial_and_prioritizes_current_document() {
    let q = IndexQueue::new();
    let active = Arc::new(AtomicUsize::new(0));
    let peak_seen = Arc::new(AtomicUsize::new(0));
    let order = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));

    let job = |key: &str, priority: bool| IndexJob {
        doc_key: key.into(),
        path: format!("D:/{key}.md"),
        kind: "markdown".into(),
        priority,
    };
    // 先入队再启动工作线程，保证优先级顺序可确定地断言。
    assert!(q.enqueue(job("a", false)));
    assert!(!q.enqueue(job("a", false)), "同一 doc_key 不重复入队");
    assert!(q.enqueue(job("b", false)));
    assert!(q.enqueue(job("c", false)));
    assert!(q.enqueue(job("current", true)), "当前阅读文档插队");
    assert!(q.enqueue(job("fail", false)));

    {
        let active = active.clone();
        let peak_seen = peak_seen.clone();
        let order = order.clone();
        q.start(Arc::new(move |job: IndexJob| {
            let now_active = active.fetch_add(1, Ordering::SeqCst) + 1;
            peak_seen.fetch_max(now_active, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(12));
            order.lock().unwrap().push(job.doc_key.clone());
            active.fetch_sub(1, Ordering::SeqCst);
            if job.doc_key == "fail" {
                JobOutcome::failed(&job.doc_key, "boom")
            } else {
                JobOutcome::indexed(&job.doc_key)
            }
        }));
    }

    assert!(q.wait_idle(Duration::from_secs(5)), "队列应在限定时间内清空");
    let stats = q.stats();
    assert_eq!(peak_seen.load(Ordering::SeqCst), 1, "全局并发必须为 1");
    assert_eq!(stats.peak_concurrency, 1);
    assert_eq!(stats.processed, 5);
    assert_eq!(stats.failed, 1);
    assert_eq!(stats.last_error.as_deref(), Some("boom"));
    assert!(!q.is_busy());
    let order = order.lock().unwrap().clone();
    assert_eq!(order[0], "current", "priority 任务最先处理，实际顺序：{order:?}");
    assert_eq!(order.len(), 5);
    assert!(matches!(JobStatus::Indexed, JobStatus::Indexed));
    q.shutdown();
}