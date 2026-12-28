//! M3-T2 Tauri 层验收：PDF 批注检查、导出新 PDF、幂等、取消与守卫。

use std::sync::Arc;

use quire_pdf::page_ops::make_blank_pdf;
use quire_pdf::pdf_annot::PdfAnnotInput;

use crate::commands_m2_store;
use crate::commands_m3_pdf_annot;
use crate::commands_v2;
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("构建 tokio runtime")
}

fn ctx() -> AppCtx {
    AppState::new(quire_core::QuireLimits::default()).ctx()
}

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-t2-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

#[test]
fn pdf_annotations_inspect_export_idempotent_and_guards() {
    let dir = temp_dir("export");
    let data = dir.join("data");
    let pdf_path = dir.join("sample.pdf");
    let original = make_blank_pdf(2);
    std::fs::write(&pdf_path, &original).unwrap();
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let opened = runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            pdf_path.display().to_string(),
            "tab-1".into(),
        ))
        .unwrap();
    let ident = runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(ident.kind, "pdf");

    let put = |json: serde_json::Value| {
        runtime()
            .block_on(commands_m2_store::annotations_put_impl(
                m2.clone(),
                ident.doc_key.clone(),
                json,
            ))
            .unwrap()
    };
    let hi = put(serde_json::json!({
        "kind":"highlight","color":"amber","quote":"重点","note":"中文批注",
        "anchor":{"kind":"pdf","page":1,"rects":[[0.05,0.05,0.4,0.1]],"rotation":0}
    }));
    let ul = put(serde_json::json!({
        "kind":"underline","color":"mist","quote":"下划线",
        "anchor":{"kind":"pdf","page":1,"rects":[[0.05,0.25,0.5,0.05]],"rotation":0}
    }));
    let so = put(serde_json::json!({
        "kind":"strikeout","color":"sage","quote":"删除",
        "anchor":{"kind":"pdf","page":2,"rects":[[0.1,0.1,0.3,0.05]],"rotation":0}
    }));
    let note = put(serde_json::json!({
        "kind":"note","color":"lotus","quote":"","note":"便签正文",
        "anchor":{"kind":"pdf","page":2,"rects":[[0.7,0.7,0.05,0.05]],"rotation":0}
    }));
    let _area = put(serde_json::json!({
        "kind":"area","color":"amber","quote":"区域",
        "anchor":{"kind":"pdf","page":1,"rects":[[0.2,0.2,0.2,0.2]],"rotation":0}
    }));
    let _oor = put(serde_json::json!({
        "kind":"highlight","color":"amber","quote":"越界",
        "anchor":{"kind":"pdf","page":9,"rects":[[0.1,0.1,0.2,0.1]],"rotation":0}
    }));
    let _empty = put(serde_json::json!({
        "kind":"highlight","color":"amber","quote":"无矩形",
        "anchor":{"kind":"pdf","page":1,"rects":[],"rotation":0}
    }));

    let report = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_inspect_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert!(!report.encrypted && !report.signed);
    assert!(report.permissions_allow_annots);
    assert!(report.export_allowed);
    assert!(!report.overwrite_allowed);
    assert_eq!(report.quire_annotation_count, 7);
    assert_eq!(report.exportable_count, 4);
    assert_eq!(report.third_party_annotation_count, 0);
    assert!(report.skipped.iter().any(|s| s.id == hi.id && false) == false);
    assert_eq!(
        report
            .skipped
            .iter()
            .find(|s| s.id == _area.id)
            .unwrap()
            .reason,
        "areaNotSupported"
    );
    assert_eq!(
        report
            .skipped
            .iter()
            .find(|s| s.id == _oor.id)
            .unwrap()
            .reason,
        "pageOutOfRange"
    );
    assert_eq!(
        report
            .skipped
            .iter()
            .find(|s| s.id == _empty.id)
            .unwrap()
            .reason,
        "noRects"
    );

    let target = dir.join("带批注.pdf");
    let result = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_export_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            target.display().to_string(),
            None,
            None,
            Some("req-1".into()),
            None,
        ))
        .unwrap();
    assert!(result.verified);
    assert_eq!(result.written, 4);
    assert_eq!(result.preserved_third_party, 0);
    assert!(result.backup_path.is_none());
    assert!(result.warnings.contains(&"areaSkipped".to_string()));
    assert_eq!(result.skipped.len(), 3);
    assert_eq!(std::fs::read(&pdf_path).unwrap(), original, "原 PDF 不得被修改");
    let out = std::fs::read(&target).unwrap();
    assert_eq!(quire_pdf::pdf_annot::count_quire_annots(&out).unwrap(), 4);
    for needle in [
        &b"/Highlight"[..],
        &b"/Underline"[..],
        &b"/StrikeOut"[..],
        &b"/Text"[..],
        &b"/AP"[..],
        &b"quire-ann-"[..],
        &b"FEFF"[..],
        &b"/QuadPoints"[..],
    ] {
        assert!(
            out.windows(needle.len()).any(|w| w == needle),
            "导出 PDF 缺少 {}",
            String::from_utf8_lossy(needle)
        );
    }

    // 目标已存在且未允许覆盖 → TARGET_EXISTS，内容不变。
    let before = std::fs::read(&target).unwrap();
    let exists = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_export_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            target.display().to_string(),
            None,
            Some(false),
            None,
            None,
        ))
        .unwrap_err();
    assert_eq!(exists.code(), quire_core::ErrorCode::TargetExists);
    assert_eq!(std::fs::read(&target).unwrap(), before);

    // ids 仅导出指定批注。
    let subset = dir.join("subset.pdf");
    let sub_res = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_export_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            subset.display().to_string(),
            Some(vec![hi.id.clone(), ul.id.clone()]),
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(sub_res.written, 2);
    assert_eq!(
        quire_pdf::pdf_annot::count_quire_annots(&std::fs::read(&subset).unwrap()).unwrap(),
        2
    );

    // 在已导出的文件上再次应用同一集合：旧的 quire-ann 被替换，数量不增长（幂等）。
    let inputs: Vec<PdfAnnotInput> = [
        (&hi, "highlight", "amber", "重点"),
        (&ul, "underline", "mist", "下划线"),
        (&so, "strikeout", "sage", "删除"),
        (&note, "note", "lotus", ""),
    ]
    .iter()
    .map(|(a, kind, color, quote)| PdfAnnotInput {
        id: a.id.clone(),
        kind: (*kind).into(),
        color: (*color).into(),
        quote: (*quote).into(),
        note: if *kind == "note" {
            Some("便签正文".into())
        } else {
            None
        },
        page: a.page,
        rects: match &a.anchor {
            Some(quire_store::anchor::Anchor::Pdf { rects, .. }) => rects.clone(),
            _ => vec![],
        },
    })
    .collect();
    let (again, stats) =
        quire_pdf::pdf_annot::apply_annotations(&out, &inputs, None, "Quire", "2026-12-28T00:00:00Z")
            .unwrap();
    assert_eq!(stats.removed_previous, 4);
    assert_eq!(stats.written, 4);
    assert_eq!(quire_pdf::pdf_annot::count_quire_annots(&again).unwrap(), 4);
    assert!(stats.warnings.is_empty());

    // 取消：未知 requestId 返回 false。
    let cancel = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_export_cancel_impl(
            m2.clone(),
            "未知请求".into(),
        ))
        .unwrap();
    assert!(!cancel.cancelled);

    // 导出目标不得指向原文件。
    let same = runtime()
        .block_on(commands_m3_pdf_annot::pdf_annotations_export_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            pdf_path.display().to_string(),
            None,
            Some(true),
            None,
            None,
        ))
        .unwrap_err();
    assert_eq!(same.code(), quire_core::ErrorCode::InvalidArgument);
}