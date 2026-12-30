//! M3-T1 验收：schema v2 迁移保数据、strikeout / 新锚点、收藏标签、游标分页、导入预览、
//! 分屏布局、伴读笔记与编辑租约。

use std::path::Path;

use quire_store::annotations::{list_annotations, put_annotation, AnnotationInput};
use quire_store::db::{list_backups, LibraryDb, LATEST_SCHEMA_VERSION};
use quire_store::identity::{resolve_document, ResolveInput};
use quire_store::m3_library::{
    self, companion_note_bind, companion_note_create, companion_note_get, companion_note_unbind,
    create_tag, delete_tag, import_paths, library_list, list_tags, rename_tag, set_doc_tags,
    set_starred, workspace_layout_get, workspace_layout_put, LibraryListQuery, PaneState,
    WorkspaceLayout,
};
use quire_store::Anchor;

fn resolve(conn: &mut rusqlite::Connection, path: &str, kind: &str, hash: &str, now: &str) -> String {
    resolve_document(
        conn,
        &ResolveInput {
            canonical_path: path,
            kind,
            blake3_hash: hash,
            size_bytes: 10,
            mtime_ns: 1,
            title: Some(&quire_store::identity::title_from_path(path)),
            now,
        },
    )
    .unwrap()
    .doc_key
}

#[test]
fn v1_database_migrates_to_latest_preserving_rows_and_creating_new_tables() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("quire-library.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(include_str!("../src/migrations/0001_init.sql"))
            .unwrap();
        conn.execute(
            "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at) VALUES ('d1', 'D:\\old.md', 'h1', 3, 1, 'markdown', '旧文档', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO annotations(id, doc_key, kind, anchor_kind, anchor_json, anchor_version, quote_exact, body_md, color, content_hash, anchor_state, sort_key, created_at, updated_at) VALUES ('a1', 'd1', 'highlight', 'text', '{\"kind\":\"text\",\"lineStart\":1,\"colStart\":1,\"lineEnd\":1,\"colEnd\":2,\"basis\":\"source\"}', 1, '旧', '旧批注', 'amber', 'h1', 'ok', 'text:000001:000001:0000000000', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
    }
    let db = LibraryDb::open(&db_path).unwrap();
    assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(LATEST_SCHEMA_VERSION, 3);
    db.with_conn(|conn| {
        let (path, title, starred, starred_at, language): (String, String, i64, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT canonical_path, title, starred, starred_at, language FROM documents WHERE doc_key='d1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap();
        assert_eq!(path, "D:\\old.md");
        assert_eq!(title, "旧文档");
        assert_eq!(starred, 0);
        assert!(starred_at.is_none() && language.is_none());
        let anns = list_annotations(conn, "d1").unwrap();
        assert_eq!(anns.len(), 1);
        assert_eq!(anns[0].id, "a1");
        assert_eq!(anns[0].note.as_deref(), Some("旧批注"));
        for table in ["library_tags", "doc_tags", "workspace_layouts", "companion_notes"] {
            let n: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='{table}'"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 1, "missing table {table}");
        }
        assert_eq!(conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
        assert_eq!(conn.query_row("SELECT version FROM schema_migrations", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
        let mut stmt = conn.prepare("PRAGMA foreign_key_check").unwrap();
        assert!(stmt.query([]).unwrap().next().unwrap().is_none());
        Ok(())
    })
    .unwrap();
    drop(db);
    let backups = list_backups(&db_path);
    assert!(backups.iter().any(|(_, p)| p.to_string_lossy().contains("pre-migrate")));
    // 再次打开幂等，不再迁移。
    let db = LibraryDb::open(&db_path).unwrap();
    db.with_conn(|conn| {
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn strikeout_and_new_anchor_kinds_roundtrip_and_validate() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let epub = resolve(conn, r"D:\books\a.epub", "epub", "he", "2026-12-28T00:00:00Z");
        let anchor = Anchor::Epub {
            spine_index: 2,
            href: "text/chapter3.xhtml".into(),
            char_start: Some(10),
            char_end: Some(20),
            element_path: Some("body/p[2]".into()),
        };
        let saved = put_annotation(
            conn,
            &epub,
            &AnnotationInput {
                id: None,
                kind: "strikeout".into(),
                color: "lotus".into(),
                quote: "删除线文字".into(),
                quote_prefix: None,
                quote_suffix: None,
                note: Some("备注".into()),
                anchor: Some(anchor),
                anchor_state: None,
            },
            "2026-12-28T00:00:01Z",
        )
        .unwrap();
        assert_eq!(saved.kind, "strikeout");
        assert!(matches!(saved.anchor, Some(Anchor::Epub { spine_index: 2, .. })));
        let listed = list_annotations(conn, &epub).unwrap();
        assert_eq!(listed[0].kind, "strikeout");

        let csv = resolve(conn, r"D:\data\a.csv", "csv", "hc", "2026-12-28T00:00:00Z");
        let csv_anchor = Anchor::Csv { row: 2, col: 3, row_end: Some(2), col_end: Some(4) };
        let saved_csv = put_annotation(
            conn,
            &csv,
            &AnnotationInput {
                id: None,
                kind: "highlight".into(),
                color: "sage".into(),
                quote: "单元格".into(),
                quote_prefix: None,
                quote_suffix: None,
                note: None,
                anchor: Some(csv_anchor),
                anchor_state: None,
            },
            "2026-12-28T00:00:02Z",
        )
        .unwrap();
        assert!(matches!(saved_csv.anchor, Some(Anchor::Csv { row: 2, col: 3, .. })));

        // 代码文件复用 TextAnchor
        let code = resolve(conn, r"D:\src\main.rs", "code", "hk", "2026-12-28T00:00:00Z");
        let text_anchor = Anchor::Text {
            line_start: 1,
            col_start: 1,
            line_end: 1,
            col_end: 5,
            char_start: Some(0),
            char_end: Some(4),
            basis: "source".into(),
        };
        let saved_code = put_annotation(
            conn,
            &code,
            &AnnotationInput {
                id: None,
                kind: "underline".into(),
                color: "mist".into(),
                quote: "fn x".into(),
                quote_prefix: None,
                quote_suffix: None,
                note: None,
                anchor: Some(text_anchor),
                anchor_state: None,
            },
            "2026-12-28T00:00:03Z",
        )
        .unwrap();
        assert!(matches!(saved_code.anchor, Some(Anchor::Text { .. })));

        // 非法 CSV / EPUB 锚点
        assert!(Anchor::Csv { row: 0, col: 0, row_end: None, col_end: None }.validate().is_ok());
        assert!(Anchor::Csv { row: 2, col: 1, row_end: Some(1), col_end: None }.validate().is_err());
        assert!(Anchor::Epub { spine_index: 0, href: "".into(), char_start: None, char_end: None, element_path: None }.validate().is_err());
        assert!(Anchor::Epub { spine_index: 0, href: "a.xhtml".into(), char_start: Some(5), char_end: Some(2), element_path: None }.validate().is_err());
        Ok(())
    })
    .unwrap();
}

#[test]
fn star_tags_filter_and_cursor_pagination() {
    let db = LibraryDb::open_in_memory().unwrap();
    let now = "2026-12-28T00:00:00Z";
    db.with_conn(|conn| {
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let rows = [
            ("d0", r"D:\m\a.md", "markdown", "Alpha", "2026-12-28T01:00:00Z", 1, Some("2026-12-28T04:00:00Z")),
            ("d1", r"D:\m\b.md", "markdown", "bravo", "2026-12-28T02:00:00Z", 1, Some("2026-12-28T03:00:00Z")),
            ("d2", r"D:\m\c.csv", "csv", "Charlie", "2026-12-28T03:00:00Z", 0, None),
            ("d3", r"D:\m\d.rs", "code", "delta", "2026-12-28T04:00:00Z", 0, None),
            ("d4", r"D:\m\e.epub", "epub", "Echo", "2026-12-28T05:00:00Z", 1, Some("2026-12-28T05:00:00Z")),
            ("d5", r"D:\m\f.txt", "text", "foxtrot", "2026-12-28T06:00:00Z", 0, None),
            ("d6", r"D:\m\g.md", "markdown", "Golf", "2026-12-28T07:00:00Z", 0, None),
        ];
        for (key, path, kind, title, last, starred, starred_at) in rows {
            conn.execute(
                "INSERT INTO documents(doc_key, canonical_path, blake3_hash, size_bytes, mtime_ns, kind, title, missing, first_seen_at, last_opened_at, starred, starred_at) VALUES (?1, ?2, ?3, 10, 1, ?4, ?5, 0, ?6, ?6, ?7, ?8)",
                rusqlite::params![key, path, format!("h-{key}"), kind, title, last, starred, starred_at],
            )
            .unwrap();
        }

        // 每种排序沿游标翻完：3 + 3 + 1，无重复无遗漏。
        for sort in ["lastOpened", "title", "starredAt"] {
            let mut cursor = None;
            let mut keys = Vec::new();
            let mut pages = 0;
            loop {
                let page = library_list(
                    conn,
                    &LibraryListQuery {
                        limit: Some(3),
                        cursor: cursor.clone(),
                        sort: Some(sort.into()),
                        starred: None,
                        tag_ids: vec![],
                        tag_match: None,
                        kinds: vec![],
                        query: None,
                    },
                )
                .unwrap();
                pages += 1;
                keys.extend(page.items.iter().map(|i| i.doc_key.clone()));
                cursor = page.next_cursor;
                if cursor.is_none() {
                    break;
                }
                assert!(pages < 10);
            }
            keys.sort();
            assert_eq!(keys, vec!["d0", "d1", "d2", "d3", "d4", "d5", "d6"], "sort={sort}");
            assert_eq!(pages, 3, "sort={sort}");
        }

        // 排序正确性
        let page = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(10),
                cursor: None,
                sort: Some("lastOpened".into()),
                starred: None,
                tag_ids: vec![],
                tag_match: None,
                kinds: vec![],
                query: None,
            },
        )
        .unwrap();
        assert_eq!(page.items.first().unwrap().doc_key, "d6");
        assert_eq!(page.items.last().unwrap().doc_key, "d0");

        let title_page = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(10),
                cursor: None,
                sort: Some("title".into()),
                starred: None,
                tag_ids: vec![],
                tag_match: None,
                kinds: vec![],
                query: None,
            },
        )
        .unwrap();
        assert_eq!(title_page.items[0].title, "Alpha");
        assert_eq!(title_page.items[1].title, "bravo");

        let starred_page = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(10),
                cursor: None,
                sort: Some("starredAt".into()),
                starred: None,
                tag_ids: vec![],
                tag_match: None,
                kinds: vec![],
                query: None,
            },
        )
        .unwrap();
        let order: Vec<&str> = starred_page.items.iter().map(|i| i.doc_key.as_str()).collect();
        assert_eq!(order, vec!["d4", "d0", "d1", "d2", "d3", "d5", "d6"]);

        // 收藏幂等保留 starredAt；取消清空
        let first = set_starred(conn, "d2", true, "2026-12-28T08:00:00Z").unwrap();
        assert_eq!(first.starred_at.as_deref(), Some("2026-12-28T08:00:00Z"));
        let again = set_starred(conn, "d2", true, "2026-12-28T09:00:00Z").unwrap();
        assert_eq!(again.starred_at.as_deref(), Some("2026-12-28T08:00:00Z"));
        let off = set_starred(conn, "d2", false, "2026-12-28T10:00:00Z").unwrap();
        assert!(!off.starred && off.starred_at.is_none());

        // 标签：NFKC + 大小写去重；重名 TAG_EXISTS
        let t1 = create_tag(conn, "  重要  ", Some("lotus"), now).unwrap();
        assert_eq!(t1.name, "重要");
        let dup = create_tag(conn, "重要", None, now).unwrap_err();
        assert_eq!(dup.code(), quire_core::ErrorCode::TagExists);
        let t2 = create_tag(conn, "ＡＢＣ", Some("mist"), now).unwrap();
        assert_eq!(create_tag(conn, "abc", None, now).unwrap_err().code(), quire_core::ErrorCode::TagExists);
        let t3 = create_tag(conn, "待读", Some("slate"), now).unwrap();
        assert!(create_tag(conn, "待读", Some("pink"), now).is_err());

        set_doc_tags(conn, "d0", &[t1.id]).unwrap();
        set_doc_tags(conn, "d1", &[t1.id, t2.id, t2.id]).unwrap();
        set_doc_tags(conn, "d2", &[t1.id, t2.id]).unwrap();
        set_doc_tags(conn, "d3", &[t2.id]).unwrap();
        let renamed = rename_tag(conn, t2.id, "ABC").unwrap();
        assert_eq!(renamed.name, "ABC");
        assert_eq!(rename_tag(conn, t3.id, "abc").unwrap_err().code(), quire_core::ErrorCode::TagExists);

        let all = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(20),
                cursor: None,
                sort: None,
                starred: None,
                tag_ids: vec![t1.id, t2.id],
                tag_match: Some("all".into()),
                kinds: vec![],
                query: None,
            },
        )
        .unwrap();
        let mut all_keys: Vec<_> = all.items.iter().map(|i| i.doc_key.clone()).collect();
        all_keys.sort();
        assert_eq!(all_keys, vec!["d1", "d2"]);

        let any = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(20),
                cursor: None,
                sort: None,
                starred: None,
                tag_ids: vec![t1.id, t2.id],
                tag_match: Some("any".into()),
                kinds: vec![],
                query: None,
            },
        )
        .unwrap();
        let mut any_keys: Vec<_> = any.items.iter().map(|i| i.doc_key.clone()).collect();
        any_keys.sort();
        assert_eq!(any_keys, vec!["d0", "d1", "d2", "d3"]);

        let filtered = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(20),
                cursor: None,
                sort: None,
                starred: Some(true),
                tag_ids: vec![],
                tag_match: None,
                kinds: vec!["md".into()],
                query: Some("alp".into()),
            },
        )
        .unwrap();
        assert_eq!(filtered.items.len(), 1);
        assert_eq!(filtered.items[0].doc_key, "d0");

        // 删除标签级联解除文档关联；annotation_tags 不受影响
        delete_tag(conn, t1.id).unwrap();
        assert!(list_tags(conn).unwrap().iter().all(|t| t.id != t1.id));
        let remain = m3_library::tags_for_doc(conn, "d1").unwrap();
        assert_eq!(remain.len(), 1);
        assert_eq!(remain[0].id, t2.id);
        Ok(())
    })
    .unwrap();
}

#[test]
fn import_recursive_duplicate_unsupported_and_preview() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("drop");
    std::fs::create_dir_all(root.join("nested")).unwrap();
    std::fs::write(root.join("a.md"), "# 标题\n正文").unwrap();
    std::fs::write(root.join("table.csv"), "name,age\nAlice,30\nBob,25\n").unwrap();
    std::fs::write(root.join("main.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
    std::fs::write(root.join("pic.bin"), [1u8, 2, 3]).unwrap();
    std::fs::write(root.join("nested/b.epub"), b"not a real epub").unwrap();
    std::fs::write(root.join(".hidden.md"), "hidden").unwrap();

    let db = LibraryDb::open_in_memory().unwrap();
    // 预先登记 a.md 为已存在，导入时应计 duplicate
    db.with_conn(|conn| {
        resolve(conn, &root.join("a.md").display().to_string(), "markdown", "ha", "2026-12-28T00:00:00Z");
        Ok(())
    })
    .unwrap();

    // 非递归：只导入顶层文件，nested 不入库
    let r1 = import_paths(&db, &[root.display().to_string()], false, "2026-12-28T01:00:00Z").unwrap();
    let imported_names: Vec<String> = r1
        .imported
        .iter()
        .map(|i| Path::new(&i.path).file_name().unwrap().to_string_lossy().to_string())
        .collect();
    assert_eq!(imported_names, vec!["main.rs", "table.csv"]);
    assert_eq!(r1.duplicates.len(), 1);
    assert!(r1.duplicates[0].ends_with("a.md"));
    assert_eq!(r1.unsupported.len(), 1);
    assert!(r1.unsupported[0].ends_with("pic.bin"));
    assert!(r1.failed.is_empty());

    // 递归再导：只新增 nested/b.epub
    let r2 = import_paths(&db, &[root.display().to_string()], true, "2026-12-28T02:00:00Z").unwrap();
    assert_eq!(r2.imported.len(), 1);
    assert_eq!(r2.imported[0].kind, "epub");
    assert_eq!(r2.duplicates.len(), 3);

    // 预览
    db.with_conn(|conn| {
        let page = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(20),
                cursor: None,
                sort: None,
                starred: None,
                tag_ids: vec![],
                tag_match: None,
                kinds: vec!["csv".into()],
                query: None,
            },
        )
        .unwrap();
        let csv_key = &page.items[0].doc_key;
        let p = m3_library::library_preview(conn, csv_key, Some(2)).unwrap();
        assert_eq!(p.kind, "csv");
        assert_eq!(p.rows.len(), 2);
        assert_eq!(p.rows[0], vec!["name", "age"]);
        assert_eq!(p.rows[1], vec!["Alice", "30"]);

        let page = library_list(
            conn,
            &LibraryListQuery {
                limit: Some(20),
                cursor: None,
                sort: None,
                starred: None,
                tag_ids: vec![],
                tag_match: None,
                kinds: vec!["code".into()],
                query: None,
            },
        )
        .unwrap();
        let code_key = &page.items[0].doc_key;
        let p = m3_library::library_preview(conn, code_key, Some(2)).unwrap();
        assert_eq!(p.kind, "code");
        assert_eq!(p.language.as_deref(), Some("rust"));
        assert_eq!(p.lines.len(), 2);
        assert!(p.lines[0].starts_with("fn main"));
        assert_eq!(m3_library::library_preview(conn, "missing", None).unwrap_err().code(), quire_core::ErrorCode::NotFound);
        Ok(())
    })
    .unwrap();
}

#[test]
fn workspace_layout_validation_and_missing_docs_are_tolerated() {
    let db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        assert!(workspace_layout_get(conn, "main").unwrap().is_none());
        let layout = WorkspaceLayout {
            mode: "split".into(),
            orientation: "vertical".into(),
            ratio: 0.42,
            primary: Some(PaneState {
                doc_key: Some("missing-doc-key".into()),
                role: "document".into(),
                locator: Some(Anchor::Text {
                    line_start: 1,
                    col_start: 1,
                    line_end: 1,
                    col_end: 2,
                    char_start: Some(0),
                    char_end: Some(1),
                    basis: "source".into(),
                }),
            }),
            secondary: Some(PaneState {
                doc_key: None,
                role: "companionNote".into(),
                locator: None,
            }),
        };
        let ts = workspace_layout_put(conn, "main", &layout, "2026-12-28T00:00:00Z").unwrap();
        let (got, updated) = workspace_layout_get(conn, "main").unwrap().unwrap();
        assert_eq!(got, layout);
        assert_eq!(updated, ts);

        let bad = WorkspaceLayout { ratio: 0.9, ..layout.clone() };
        assert!(workspace_layout_put(conn, "main", &bad, "2026-12-28T00:01:00Z").is_err());
        let bad_role = WorkspaceLayout {
            primary: Some(PaneState { role: "other".into(), ..layout.primary.clone().unwrap() }),
            ..layout.clone()
        };
        assert!(workspace_layout_put(conn, "main", &bad_role, "2026-12-28T00:01:00Z").is_err());
        let empty_key = WorkspaceLayout { mode: "invalid".into(), ..layout };
        assert!(workspace_layout_put(conn, "main", &empty_key, "2026-12-28T00:01:00Z").is_err());
        Ok(())
    })
    .unwrap();
}

#[test]
fn companion_note_create_bind_missing_and_unbind() {
    let dir = tempfile::tempdir().unwrap();
    let notes_dir = dir.path().join("notes");
    let src_path = dir.path().join("报告.pdf");
    std::fs::write(&src_path, b"%PDF-1.4 fake").unwrap();
    let db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let source = resolve(conn, &src_path.display().to_string(), "pdf", "hs", "2026-12-28T00:00:00Z");
        assert!(companion_note_get(conn, &source).unwrap().is_none());

        let c1 = companion_note_create(conn, &notes_dir, &source, None, "2026-12-28T00:01:00Z").unwrap();
        assert!(c1.note_path.ends_with("报告-笔记.md"));
        assert!(!c1.note_missing);
        assert!(Path::new(&c1.note_path).is_file());

        let c2 = companion_note_create(conn, &notes_dir, &source, None, "2026-12-28T00:02:00Z").unwrap();
        assert!(c2.note_path.ends_with("报告-笔记 (2).md"));
        assert_ne!(c1.note_doc_key, c2.note_doc_key);
        assert_eq!(companion_note_get(conn, &source).unwrap().unwrap().note_doc_key, c2.note_doc_key);

        // 用户自选路径
        let custom = dir.path().join("custom");
        let c3 = companion_note_create(conn, &notes_dir, &source, Some(&custom), "2026-12-28T00:03:00Z").unwrap();
        assert_eq!(Path::new(&c3.note_path).parent().unwrap(), custom.as_path());
        assert!(!c3.note_missing);

        // 通过 notePath 绑定会先身份匹配
        let ext_path = dir.path().join("外部笔记.md");
        std::fs::write(&ext_path, "外部内容").unwrap();
        let bound = companion_note_bind(conn, &source, None, Some(&ext_path.display().to_string()), "2026-12-28T00:04:00Z").unwrap();
        assert!(bound.note_path.ends_with("外部笔记.md"));
        assert!(!bound.note_missing);

        // 文件删除后 noteMissing 为 true 但不报错、不丢绑定
        let lost = Path::new(&bound.note_path).to_path_buf();
        std::fs::remove_file(&lost).unwrap();
        let after = companion_note_get(conn, &source).unwrap().unwrap();
        assert!(after.note_missing);
        assert_eq!(after.note_doc_key, bound.note_doc_key);

        // 参数校验与解绑
        assert!(companion_note_bind(conn, &source, None, None, "2026-12-28T00:05:00Z").is_err());
        assert!(companion_note_bind(
            conn,
            &source,
            Some(&bound.note_doc_key),
            Some(&ext_path.display().to_string()),
            "2026-12-28T00:05:00Z"
        )
        .is_err());
        companion_note_unbind(conn, &source).unwrap();
        assert!(companion_note_get(conn, &source).unwrap().is_none());
        assert!(companion_note_unbind(conn, &source).is_err());
        Ok(())
    })
    .unwrap();
}
