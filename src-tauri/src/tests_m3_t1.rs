//! M3-T1 Tauri 层验收：书库列表/收藏/标签/导入/预览、布局、伴读笔记与编辑租约命令。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_store::m3_lease::EditLeaseManager;
use quire_store::m3_library::{PaneState, WorkspaceLayout};

use crate::commands_m3_library;
use crate::m2_state::M2Backend;

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("构建 tokio runtime")
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-t1-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

#[test]
fn library_commands_import_star_tags_filter_preview() {
    let dir = temp_dir("library");
    let drop = dir.join("drop");
    std::fs::create_dir_all(drop.join("nested")).unwrap();
    std::fs::write(drop.join("alpha.md"), "# Alpha\nhello").unwrap();
    std::fs::write(drop.join("table.csv"), "k,v\nx,1\ny,2\n").unwrap();
    std::fs::write(drop.join("nested/b.rs"), "fn main() {}\n").unwrap();
    std::fs::write(drop.join("ignore.png"), [0u8, 1, 2]).unwrap();

    let m2 = Arc::new(M2Backend::open(&dir).unwrap());
    let rt = runtime();
    let imported = rt
        .block_on(commands_m3_library::library_import_impl(
            m2.clone(),
            vec![drop.display().to_string()],
            Some(false),
        ))
        .unwrap();
    assert_eq!(imported.imported.len(), 2);
    assert_eq!(imported.unsupported.len(), 1);
    assert!(imported.failed.is_empty());

    let rt2 = runtime();
    let imported2 = rt2
        .block_on(commands_m3_library::library_import_impl(
            m2.clone(),
            vec![drop.display().to_string()],
            Some(true),
        ))
        .unwrap();
    assert_eq!(imported2.imported.len(), 1);
    assert_eq!(imported2.imported[0].kind, "code");
    assert_eq!(imported2.duplicates.len(), 2);

    let page = rt
        .block_on(commands_m3_library::library_list_impl(
            m2.clone(),
            None,
            Some("title".into()),
            Some(2),
            None,
        ))
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert!(page.next_cursor.is_some());
    let next = rt
        .block_on(commands_m3_library::library_list_impl(
            m2.clone(),
            None,
            Some("title".into()),
            Some(2),
            page.next_cursor,
        ))
        .unwrap();
    assert_eq!(next.items.len(), 1);
    assert!(next.next_cursor.is_none());

    let md = page.items.iter().find(|i| i.kind == "markdown").unwrap().clone();
    let starred = rt
        .block_on(commands_m3_library::library_set_starred_impl(
            m2.clone(),
            md.doc_key.clone(),
            true,
        ))
        .unwrap();
    assert!(starred.starred && starred.starred_at.is_some());

    let tag = rt
        .block_on(commands_m3_library::library_tags_create_impl(
            m2.clone(),
            "重点".into(),
            Some("lotus".into()),
        ))
        .unwrap();
    let dup = rt
        .block_on(commands_m3_library::library_tags_create_impl(
            m2.clone(),
            "重点".into(),
            None,
        ))
        .unwrap_err();
    assert_eq!(dup.code(), quire_core::ErrorCode::TagExists);
    let tags = rt
        .block_on(commands_m3_library::library_doc_tags_set_impl(
            m2.clone(),
            md.doc_key.clone(),
            vec![tag.id],
        ))
        .unwrap();
    assert_eq!(tags.tags.len(), 1);
    assert_eq!(tags.tags[0].doc_count, 1);

    let filtered = rt
        .block_on(commands_m3_library::library_list_impl(
            m2.clone(),
            Some(commands_m3_library::LibraryListFilter {
                starred: Some(true),
                tag_ids: vec![tag.id],
                tag_match: Some("all".into()),
                kinds: vec!["md".into()],
                query: Some("alpha".into()),
            }),
            Some("lastOpened".into()),
            Some(2),
            None,
        ))
        .unwrap();
    assert_eq!(filtered.items.len(), 1);
    assert_eq!(filtered.items[0].doc_key, md.doc_key);

    let csv = next.items.iter().find(|i| i.kind == "csv").unwrap().clone();
    let preview = rt
        .block_on(commands_m3_library::library_preview_impl(
            m2.clone(),
            csv.doc_key.clone(),
            Some(2),
        ))
        .unwrap();
    assert_eq!(preview.rows.len(), 2);
    assert_eq!(preview.rows[0], vec!["k", "v"]);
    assert_eq!(preview.rows[1], vec!["x", "1"]);

    let renamed = rt
        .block_on(commands_m3_library::library_tags_rename_impl(
            m2.clone(),
            tag.id,
            "核心".into(),
        ))
        .unwrap();
    assert_eq!(renamed.name, "核心");
    let deleted = rt
        .block_on(commands_m3_library::library_tags_delete_impl(m2.clone(), tag.id))
        .unwrap();
    assert!(deleted.deleted && deleted.tag_id == tag.id);
    assert!(rt.block_on(commands_m3_library::library_tags_list_impl(m2.clone())).unwrap().is_empty());
}

#[test]
fn layout_companion_note_and_lease_commands() {
    let dir = temp_dir("workspace");
    let doc_path = dir.join("原文.md");
    std::fs::write(&doc_path, "# 原文\n正文").unwrap();
    let m2 = Arc::new(M2Backend::open(&dir).unwrap());
    let rt = runtime();
    let imported = rt
        .block_on(commands_m3_library::library_import_impl(
            m2.clone(),
            vec![doc_path.display().to_string()],
            Some(false),
        ))
        .unwrap();
    let doc_key = imported.imported[0].doc_key.clone();

    // 布局：允许引用缺失文档
    assert!(rt
        .block_on(commands_m3_library::workspace_layout_get_impl(m2.clone(), None))
        .unwrap()
        .is_none());
    let layout = WorkspaceLayout {
        mode: "split".into(),
        orientation: "horizontal".into(),
        ratio: 0.5,
        primary: Some(PaneState {
            doc_key: Some(doc_key.clone()),
            role: "document".into(),
            locator: None,
        }),
        secondary: Some(PaneState {
            doc_key: Some("gone-doc".into()),
            role: "companionNote".into(),
            locator: None,
        }),
    };
    let put = rt
        .block_on(commands_m3_library::workspace_layout_put_impl(
            m2.clone(),
            None,
            layout.clone(),
        ))
        .unwrap();
    assert!(!put.updated_at.is_empty());
    let got = rt
        .block_on(commands_m3_library::workspace_layout_get_impl(m2.clone(), None))
        .unwrap();
    assert_eq!(got.unwrap(), layout);
    let bad = WorkspaceLayout { ratio: 0.95, ..layout };
    assert!(rt
        .block_on(commands_m3_library::workspace_layout_put_impl(m2.clone(), None, bad))
        .is_err());

    // 伴读笔记：默认目录 + 自动编号 + 解绑
    let note = rt
        .block_on(commands_m3_library::companion_note_create_impl(
            m2.clone(),
            doc_key.clone(),
            None,
        ))
        .unwrap();
    assert!(!note.note_missing);
    assert!(Path::new(&note.note_path).is_file());
    assert!(note.note_path.contains("notes"));
    let note2 = rt
        .block_on(commands_m3_library::companion_note_create_impl(
            m2.clone(),
            doc_key.clone(),
            None,
        ))
        .unwrap();
    assert_ne!(note.note_doc_key, note2.note_doc_key);
    let got_note = rt
        .block_on(commands_m3_library::companion_note_get_impl(m2.clone(), doc_key.clone()))
        .unwrap()
        .unwrap();
    assert_eq!(got_note.note_doc_key, note2.note_doc_key);
    rt.block_on(commands_m3_library::companion_note_unbind_impl(m2.clone(), doc_key.clone()))
        .unwrap();
    assert!(rt
        .block_on(commands_m3_library::companion_note_get_impl(m2.clone(), doc_key.clone()))
        .unwrap()
        .is_none());

    // 用户自选路径绑定
    let ext = dir.join("我的笔记.md");
    std::fs::write(&ext, "外部").unwrap();
    let bound = rt
        .block_on(commands_m3_library::companion_note_bind_impl(
            m2.clone(),
            doc_key.clone(),
            None,
            Some(ext.display().to_string()),
        ))
        .unwrap();
    assert!(bound.note_path.ends_with("我的笔记.md"));

    // 编辑租约
    let leases = Arc::new(EditLeaseManager::new());
    let missing = rt
        .block_on(commands_m3_library::edit_lease_acquire_impl(
            m2.clone(),
            leases.clone(),
            "missing".into(),
            "holder-a".into(),
            None,
        ))
        .unwrap_err();
    assert_eq!(missing.code(), quire_core::ErrorCode::NotFound);
    let a = rt
        .block_on(commands_m3_library::edit_lease_acquire_impl(
            m2.clone(),
            leases.clone(),
            doc_key.clone(),
            "holder-a".into(),
            None,
        ))
        .unwrap();
    let lease_a = a.result.lease_id.unwrap();
    let conflict = rt
        .block_on(commands_m3_library::edit_lease_acquire_impl(
            m2.clone(),
            leases.clone(),
            doc_key.clone(),
            "holder-b".into(),
            None,
        ))
        .unwrap();
    assert!(!conflict.result.granted);
    assert_eq!(conflict.result.current_holder_id.as_deref(), Some("holder-a"));
    assert_eq!(
        leases.check_active(&doc_key, None).unwrap_err().code(),
        quire_core::ErrorCode::EditLeaseConflict
    );
    let takeover = rt
        .block_on(commands_m3_library::edit_lease_acquire_impl(
            m2.clone(),
            leases.clone(),
            doc_key.clone(),
            "holder-b".into(),
            Some(true),
        ))
        .unwrap();
    assert_eq!(takeover.event.unwrap().reason, "takenOver");
    let lease_b = takeover.result.lease_id.unwrap();
    assert!(rt
        .block_on(commands_m3_library::edit_lease_release_impl(
            leases.clone(),
            doc_key.clone(),
            lease_a,
        ))
        .is_err());
    rt.block_on(commands_m3_library::edit_lease_release_impl(
        leases.clone(),
        doc_key.clone(),
        lease_b,
    ))
    .unwrap();
    assert!(leases.check_active(&doc_key, None).is_ok());
}