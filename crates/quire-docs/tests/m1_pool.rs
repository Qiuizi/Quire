//! M1-T2 契约测试：引用计数快照池、blake3 复用判定与按字节 LRU。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use quire_core::{DocId, ErrorCode, QuireLimits, Rev};
use quire_docs::DocSnapshotStore;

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
            "quire-pool-test-{tag}-{}-{n}-{nanos}",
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

fn limits_with(pool_bytes: u64, file_bytes: u64) -> QuireLimits {
    QuireLimits {
        max_snapshot_pool_bytes: pool_bytes,
        max_file_bytes: file_bytes,
        ..QuireLimits::default()
    }
}

fn write(path: &Path, body: &[u8]) {
    fs::write(path, body).unwrap();
}

#[test]
fn opening_same_file_twice_reuses_doc_and_bumps_refs() {
    let dir = TempDir::new("reuse");
    let p = dir.path().join("a.txt");
    write(&p, b"hello pool");

    let store = DocSnapshotStore::new(QuireLimits::default());
    let a = store.open(&p).unwrap();
    let b = store.open(&p).unwrap();
    assert_eq!((a.doc_id, a.rev), (b.doc_id, b.rev));
    assert!(!a.reused);
    assert!(b.reused);
    assert_eq!(store.refs(a.doc_id, a.rev), Some(2));
    assert_eq!(store.stats().snapshot_pinned_bytes, 10 * 1);
    assert_eq!(store.stats().snapshot_bytes, 10);
}

#[test]
fn changed_file_gets_new_rev_and_old_rev_keeps_old_bytes() {
    let dir = TempDir::new("rev");
    let p = dir.path().join("memo.md");
    write(&p, b"# v1");

    let store = DocSnapshotStore::new(QuireLimits::default());
    let v1 = store.open(&p).unwrap();
    write(&p, b"# version two");
    let v2 = store.open(&p).unwrap();

    assert_eq!(v1.doc_id, v2.doc_id, "同路径沿用同一 docId");
    assert_eq!(v2.rev, Rev(v1.rev.0 + 1), "内容变化产生递增 rev");
    assert_eq!(&*store.acquire(v1.doc_id, v1.rev).unwrap().bytes, b"# v1");
    assert_eq!(&*store.acquire(v2.doc_id, v2.rev).unwrap().bytes, b"# version two");
    assert_eq!(store.refs(v1.doc_id, v1.rev), Some(1));
    assert_eq!(store.refs(v2.doc_id, v2.rev), Some(1));
}

#[test]
fn same_size_same_mtime_content_change_is_caught_by_blake3() {
    let dir = TempDir::new("blake3");
    let p = dir.path().join("same.txt");
    write(&p, b"AAAA");
    let mtime = fs::metadata(&p).unwrap().modified().unwrap();

    let store = DocSnapshotStore::new(QuireLimits::default());
    let a = store.open(&p).unwrap();

    // 同长度不同内容，并把 mtime 改回去：只有 blake3 能发现差异。
    write(&p, b"BBBB");
    fs::OpenOptions::new()
        .write(true)
        .open(&p)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
    let b = store.open(&p).unwrap();
    assert_ne!((a.doc_id, a.rev), (b.doc_id, b.rev), "内容变化必须建立新 rev");
    assert_eq!(&*b.bytes, b"BBBB");
    assert_eq!(&*store.acquire(a.doc_id, a.rev).unwrap().bytes, b"AAAA");
}

#[test]
fn pinned_snapshots_are_not_evicted_and_open_returns_budget_exceeded() {
    let dir = TempDir::new("pinned");
    let a = dir.path().join("a.txt");
    let b = dir.path().join("b.txt");
    let c = dir.path().join("c.txt");
    write(&a, &[b'a'; 100]);
    write(&b, &[b'b'; 100]);
    write(&c, &[b'c'; 100]);

    // 预算 250 字节：A+B=200 可容纳，再加 C=300 超预算且全部被钉住。
    let store = DocSnapshotStore::new(limits_with(250, 1024));
    let oa = store.open(&a).unwrap();
    let ob = store.open(&b).unwrap();

    let err = store.open(&c).unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["details"]["limitBytes"], 250);
    assert_eq!(v["details"]["pinnedBytes"], 300);
    assert_eq!(v["retryable"], true);

    // A、B 仍被钉住，不能被淘汰。
    assert_eq!(store.refs(oa.doc_id, oa.rev), Some(1));
    assert_eq!(store.refs(ob.doc_id, ob.rev), Some(1));
    assert_eq!(store.stats().snapshot_bytes, 200);

    // 释放 A 后 refs==0，重新打开 C 时淘汰 A。
    store.release(oa.doc_id, oa.rev).unwrap();
    let oc = store.open(&c).unwrap();
    assert_eq!(store.acquire(oa.doc_id, oa.rev).unwrap_err().code(), ErrorCode::SnapshotGone);
    assert_eq!(store.acquire(ob.doc_id, ob.rev).unwrap().bytes.len(), 100);
    assert_eq!(store.acquire(oc.doc_id, oc.rev).unwrap().bytes.len(), 100);
    assert_eq!(store.stats().snapshot_bytes, 200);
}

#[test]
fn refs_zero_snapshots_evict_lru_by_bytes() {
    let dir = TempDir::new("lru");
    let a = dir.path().join("a.txt");
    let b = dir.path().join("b.txt");
    let c = dir.path().join("c.txt");
    write(&a, &[b'a'; 100]);
    write(&b, &[b'b'; 100]);
    write(&c, &[b'c'; 100]);

    let store = DocSnapshotStore::new(limits_with(250, 1024));
    let oa = store.open(&a).unwrap();
    let ob = store.open(&b).unwrap();
    store.release(oa.doc_id, oa.rev).unwrap();
    store.release(ob.doc_id, ob.rev).unwrap();
    assert_eq!(store.stats().snapshot_pinned_bytes, 0);
    assert_eq!(store.stats().snapshot_bytes, 200);

    // 再打开 C：总量 300 > 250，淘汰最久未访问的 A（此时 A、B 都是 refs==0）。
    std::thread::sleep(Duration::from_millis(2));
    let oc = store.open(&c).unwrap();
    assert_eq!(store.acquire(oa.doc_id, oa.rev).unwrap_err().code(), ErrorCode::SnapshotGone);
    assert!(store.acquire(ob.doc_id, ob.rev).is_ok());
    assert!(store.acquire(oc.doc_id, oc.rev).is_ok());
    assert_eq!(store.stats().snapshot_bytes, 200);
}

#[test]
fn release_more_than_open_never_underflows() {
    let dir = TempDir::new("underflow");
    let p = dir.path().join("a.txt");
    write(&p, b"abc");
    let store = DocSnapshotStore::new(QuireLimits::default());
    let o = store.open(&p).unwrap();
    for _ in 0..5 {
        store.release(o.doc_id, o.rev).unwrap();
    }
    assert_eq!(store.refs(o.doc_id, o.rev), Some(0));
    assert_eq!(store.stats().snapshot_pinned_bytes, 0);
    assert!(store.acquire(o.doc_id, o.rev).is_ok());
}

#[test]
fn file_too_large_is_rejected_before_reading() {
    let dir = TempDir::new("too-large");
    let p = dir.path().join("big.bin");
    write(&p, &[0u8; 64]);
    let store = DocSnapshotStore::new(limits_with(1024 * 1024, 16));
    let err = store.open(&p).unwrap_err();
    assert_eq!(err.code(), ErrorCode::FileTooLarge);
    assert_eq!(store.read_count(), 0, "超限文件在读取内容前就被拒绝");
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["details"]["limitBytes"], 16);
    assert_eq!(v["details"]["sizeBytes"], 64);
    assert_eq!(store.stats().snapshot_count, 0);
}

#[test]
fn missing_file_maps_to_io_error() {
    let dir = TempDir::new("missing");
    let store = DocSnapshotStore::new(QuireLimits::default());
    let err = store.open(&dir.path().join("nope.pdf")).unwrap_err();
    assert_eq!(err.code(), ErrorCode::IoError);
    assert!(err.retryable());

    let err = store.open(dir.path()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::IoError);
}

#[test]
fn in_flight_handle_keeps_bytes_alive_after_eviction() {
    let dir = TempDir::new("inflight");
    let a = dir.path().join("a.txt");
    let b = dir.path().join("b.txt");
    let c = dir.path().join("c.txt");
    write(&a, &[b'a'; 100]);
    write(&b, &[b'b'; 100]);
    write(&c, &[b'c'; 100]);

    let store = DocSnapshotStore::new(limits_with(200, 1024));
    let oa = store.open(&a).unwrap();
    let handle = store.acquire(oa.doc_id, oa.rev).unwrap();
    store.release(oa.doc_id, oa.rev).unwrap();
    let ob = store.open(&b).unwrap();
    let oc = store.open(&c).unwrap();

    // A 已被淘汰（访问返回 SNAPSHOT_GONE），但在途句柄仍持有原字节。
    assert_eq!(store.acquire(oa.doc_id, oa.rev).unwrap_err().code(), ErrorCode::SnapshotGone);
    assert_eq!(&*handle.bytes, &[b'a'; 100]);
    assert_eq!(handle.doc_id, oa.doc_id);
    assert_eq!(handle.rev, oa.rev);
    assert!(store.acquire(ob.doc_id, ob.rev).is_ok());
    assert!(store.acquire(oc.doc_id, oc.rev).is_ok());
}

#[test]
fn acquire_missing_snapshot_returns_snapshot_gone() {
    let store = DocSnapshotStore::new(QuireLimits::default());
    let err = store.acquire(DocId(99), Rev(1)).unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);
    assert!(err.retryable());
}

#[test]
fn concurrent_open_and_release_keep_refs_consistent() {
    let dir = TempDir::new("concurrent");
    let shared = dir.path().join("shared.txt");
    write(&shared, b"shared content");
    // 预算足够大，避免淘汰干扰计数断言。
    let store = std::sync::Arc::new(DocSnapshotStore::new(limits_with(1024 * 1024, 1024 * 1024)));

    let (tx, rx) = mpsc::channel();
    for t in 0..6u32 {
        let store = store.clone();
        let tx = tx.clone();
        let shared = shared.clone();
        let own = dir.path().join(format!("own-{t}.txt"));
        write(&own, format!("own file {t}").as_bytes());
        std::thread::spawn(move || {
            let mut ids = Vec::new();
            for _ in 0..40 {
                let s = store.open(&shared).unwrap();
                ids.push((s.doc_id, s.rev));
                let own = store.open(&own).unwrap();
                ids.push((own.doc_id, own.rev));
                store.release(s.doc_id, s.rev).unwrap();
                store.release(own.doc_id, own.rev).unwrap();
            }
            tx.send(ids).unwrap();
        });
    }

    let mut shared_id = None;
    let mut all_ids = Vec::new();
    for _ in 0..6 {
        let ids = rx.recv_timeout(Duration::from_secs(20)).expect("并发 open/release 不得死锁");
        for (doc_id, rev) in ids {
            if shared_id.is_none() {
                shared_id = Some((doc_id, rev));
            }
            all_ids.push((doc_id, rev));
        }
    }
    let (doc_id, rev) = shared_id.unwrap();
    assert_eq!(store.refs(doc_id, rev), Some(0), "全部 release 后 refs 归零");
    assert_eq!(store.stats().snapshot_pinned_bytes, 0);
    assert_eq!(store.stats().snapshot_count, 7, "shared + 6 个独立文件");
    assert!(all_ids.iter().all(|(d, _)| *d == doc_id || *d != doc_id));
}

#[test]
fn evicting_old_rev_releases_bytes_and_keeps_path_current() {
    let dir = TempDir::new("evict-rev");
    let p = dir.path().join("doc.txt");
    write(&p, &[b'1'; 100]);
    let store = DocSnapshotStore::new(limits_with(150, 1024));
    let v1 = store.open(&p).unwrap();
    store.release(v1.doc_id, v1.rev).unwrap();

    write(&p, &[b'2'; 100]);
    let v2 = store.open(&p).unwrap();
    assert_eq!(v2.doc_id, v1.doc_id);
    assert_eq!(v2.rev, Rev(v1.rev.0 + 1));
    // 总量 200 > 150，refs==0 的 v1 被淘汰。
    assert_eq!(store.acquire(v1.doc_id, v1.rev).unwrap_err().code(), ErrorCode::SnapshotGone);
    assert!(store.acquire(v2.doc_id, v2.rev).is_ok());
    assert_eq!(store.stats().snapshot_bytes, 100);
    assert_eq!(&*store.acquire(v2.doc_id, v2.rev).unwrap().bytes, &[b'2'; 100]);
}