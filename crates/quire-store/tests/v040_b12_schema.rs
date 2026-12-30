//! V040-B12：v2 → v3 迁移、HTML kind 修复、image kind 写入与 library_preview coverUrl。

use quire_store::db::{list_backups, LibraryDb, LATEST_SCHEMA_VERSION};
use quire_store::m3_library;

fn make_v2_db(path: &std::path::Path) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute_batch(include_str!("../src/migrations/0001_init.sql"))
        .unwrap();
    conn.execute_batch(include_str!("../src/migrations/0002_m3.sql"))
        .unwrap();
    conn.execute(
        "INSERT INTO schema_migrations(version, name, applied_at) VALUES (2, '0002_m3', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.pragma_update(None, "user_version", 2).unwrap();
}

fn insert_doc(conn: &rusqlite::Connection, key: &str, path: &str, kind: &str) {
    conn.execute(
        "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES (?1, ?2, 'h', 12, 1, ?3, 't', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        rusqlite::params![key, path, kind],
    )
    .unwrap();
}

#[test]
fn v2_to_v3_migration_fixes_html_and_allows_image_without_data_loss() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("quire-library.sqlite");
    make_v2_db(&db_path);
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        insert_doc(&conn, "html1", r"D:\docs\page.html", "unknown");
        insert_doc(&conn, "html2", r"D:\docs\other.HTM", "unknown");
        insert_doc(&conn, "md1", r"D:\docs\note.md", "markdown");
        insert_doc(&conn, "code1", r"D:\docs\main.rs", "code");
        insert_doc(&conn, "unknown1", r"D:\docs\blob.bin", "unknown");
        conn.execute(
            "INSERT INTO annotations(id, doc_key, kind, anchor_kind, anchor_json, anchor_version, quote_exact, body_md, color, content_hash, anchor_state, sort_key, created_at, updated_at) VALUES ('a1', 'md1', 'highlight', 'text', '{}', 1, 'q', 'note', 'amber', 'h', 'ok', 'text:1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO library_tags(id, name, name_norm, color, sort_order, created_at) VALUES (1, '标签', '标签', 'amber', 0, '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO doc_tags(doc_key, tag_id, created_at) VALUES ('md1', 1, '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO companion_notes(source_doc_key, note_doc_key, created_at, updated_at) VALUES ('md1', 'code1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
    }

    let db = LibraryDb::open(&db_path).unwrap();
    assert_eq!(LATEST_SCHEMA_VERSION, 3);
    assert_eq!(db.schema_version().unwrap(), 3);
    db.with_conn(|conn| {
        let kind = |key: &str| -> String {
            conn.query_row("SELECT kind FROM documents WHERE doc_key=?1", [key], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(kind("html1"), "html");
        assert_eq!(kind("html2"), "html");
        assert_eq!(kind("md1"), "markdown");
        assert_eq!(kind("code1"), "code");
        assert_eq!(kind("unknown1"), "unknown");
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 5);
        let ann: i64 = conn.query_row("SELECT COUNT(*) FROM annotations WHERE doc_key='md1'", [], |r| r.get(0)).unwrap();
        assert_eq!(ann, 1);
        let dt: i64 = conn.query_row("SELECT COUNT(*) FROM doc_tags", [], |r| r.get(0)).unwrap();
        assert_eq!(dt, 1);
        let cn: i64 = conn.query_row("SELECT COUNT(*) FROM companion_notes", [], |r| r.get(0)).unwrap();
        assert_eq!(cn, 1);

        // v3 允许写入 image kind
        insert_doc(conn, "img1", r"D:\docs\photo.png", "image");
        let image_kind: String = conn
            .query_row("SELECT kind FROM documents WHERE doc_key='img1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(image_kind, "image");

        // 非法 kind 仍受 CHECK 约束
        let bad = conn.execute(
            "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES ('bad', 'x', 'h', 1, 1, 'bogus', 't', 0, 'x', 'x')",
            [],
        );
        assert!(bad.is_err());

        let mut stmt = conn.prepare("PRAGMA foreign_key_check").unwrap();
        assert!(stmt.query([]).unwrap().next().unwrap().is_none());
        let version: i64 = conn.query_row("SELECT version FROM schema_migrations", [], |r| r.get(0)).unwrap();
        let name: String = conn.query_row("SELECT name FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!((version, name.as_str()), (3, "0003_v040"));
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
        Ok(())
    })
    .unwrap();
    drop(db);
    let backups = list_backups(&db_path);
    assert!(backups.iter().any(|(_, p)| p.to_string_lossy().contains("pre-migrate")));

    // 再次打开不重复迁移，数据保持不变
    let db = LibraryDb::open(&db_path).unwrap();
    db.with_conn(|conn| {
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 6);
        let v: i64 = conn.query_row("SELECT version FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 3);
        Ok(())
    })
    .unwrap();
}

#[test]
fn library_preview_image_returns_thumb_cover_url() {
    let dir = tempfile::tempdir().unwrap();
    let img_path = dir.path().join("photo.png");
    std::fs::write(&img_path, b"fake-png").unwrap();
    let db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES ('imgkey123', ?1, 'h', 8, 1, 'image', '照片', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [img_path.display().to_string()],
        )
        .unwrap();
        let preview = m3_library::library_preview(conn, "imgkey123", None).unwrap();
        assert_eq!(preview.kind, "image");
        let cover = preview.cover_url.unwrap();
        assert!(cover.contains("/image/key/imgkey123/thumb?size=256"), "cover={cover}");
        // Stale DB kinds ("text"/"unknown") from older versions must still yield a real image thumbnail.
        conn.execute(
            "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES ('imgstale456', ?1, 'h', 8, 1, 'text', '旧图片', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [img_path.display().to_string()],
        )
        .unwrap();
        let stale = m3_library::library_preview(conn, "imgstale456", None).unwrap();
        assert_eq!(stale.kind, "image");
        assert!(stale.cover_url.unwrap().contains("/image/key/imgstale456/thumb?size=256"));
        Ok(())
    })
    .unwrap();
}