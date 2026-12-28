//! M2-T5：纯 Rust lopdf PDF 轻量页面操作（旋转 / 删除 / 重排 / 合并 / 选页导出），
//! 导出后使用 hayro 重新打开并抽检渲染；所有操作只改内存副本，不写任何文件。

use std::collections::BTreeMap;
use std::sync::Arc;

use lopdf::{dictionary, Document, Object, ObjectId};
use quire_core::AppError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PageOp {
    Reorder { order: Vec<u32> },
    Rotate { pages: Vec<u32>, delta: u32 },
    Delete { pages: Vec<u32> },
    Insert { at: u32, source_path: String, source_pages: Option<Vec<u32>> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOpsOutput {
    pub page_count: u32,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPermissionsInfo {
    pub encrypted: bool,
    pub signed: bool,
    pub page_ops_allowed: bool,
    pub overwrite_allowed: bool,
    pub reason: Option<String>,
}

pub fn is_encrypted(bytes: &[u8]) -> bool {
    match Document::load_mem(bytes) {
        Ok(doc) => doc.get_encrypted().is_ok() || doc.trailer.get(b"Encrypt").is_ok(),
        Err(_) => false,
    }
}

pub fn is_signed(bytes: &[u8]) -> bool {
    bytes.windows(10).any(|w| w == b"/ByteRange")
}

pub fn permissions(bytes: &[u8]) -> PdfPermissionsInfo {
    let encrypted = is_encrypted(bytes) || bytes.windows(8).any(|w| w == b"/Encrypt");
    let signed = is_signed(bytes);
    let reason = if encrypted {
        Some("encrypted".into())
    } else if signed {
        Some("signed".into())
    } else {
        None
    };
    PdfPermissionsInfo {
        encrypted,
        signed,
        page_ops_allowed: !encrypted,
        overwrite_allowed: !encrypted && !signed,
        reason,
    }
}

fn reject_encrypted(bytes: &[u8]) -> Result<(), AppError> {
    if is_encrypted(bytes) || bytes.windows(8).any(|w| w == b"/Encrypt") {
        return Err(AppError::UnsupportedFormat {
            message: "此 PDF 需要密码或被加密，无法进行页面操作".into(),
            reason: Some("encrypted".into()),
        });
    }
    Ok(())
}

fn page_ids(doc: &Document) -> Vec<ObjectId> {
    doc.get_pages().into_values().collect()
}

const INHERITABLE: [&[u8]; 4] = [b"MediaBox", b"CropBox", b"Resources", b"Rotate"];

/// 把继承的 MediaBox / CropBox / Resources / Rotate 落到每个页面自身。
fn flatten_inherited(doc: &mut Document) -> Result<(), AppError> {
    let ids = page_ids(doc);
    for id in ids {
        let mut inherited: BTreeMap<Vec<u8>, Object> = BTreeMap::new();
        let mut parent_ref = doc
            .get_dictionary(id)
            .ok()
            .and_then(|d| d.get(b"Parent").ok())
            .and_then(|o| o.as_reference().ok());
        let mut guard = 0;
        while let Some(pid) = parent_ref {
            guard += 1;
            if guard > 64 {
                break;
            }
            if let Ok(dict) = doc.get_dictionary(pid) {
                for key in INHERITABLE {
                    if !inherited.contains_key(key) {
                        if let Ok(v) = dict.get(key) {
                            inherited.insert(key.to_vec(), v.clone());
                        }
                    }
                }
                parent_ref = dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
            } else {
                break;
            }
        }
        let page = doc.get_dictionary_mut(id).map_err(|e| AppError::parse_failed(format!("页面字典缺失：{e}")))?;
        for (key, val) in inherited {
            if !page.has(key.as_slice()) {
                page.set(key, val);
            }
        }
    }
    Ok(())
}

fn has_outlines(doc: &Document) -> bool {
    doc.trailer
        .get(b"Root")
        .and_then(|o| o.as_reference())
        .ok()
        .and_then(|rid| doc.get_dictionary(rid).ok())
        .and_then(|c| c.get(b"Outlines").ok())
        .is_some()
}

fn pages_root(doc: &Document) -> Result<ObjectId, AppError> {
    let root_id = doc
        .trailer
        .get(b"Root")
        .and_then(|o| o.as_reference())
        .map_err(|_| AppError::parse_failed("PDF 缺少 Catalog"))?;
    let catalog = doc.get_dictionary(root_id).map_err(|e| AppError::parse_failed(format!("PDF Catalog 损坏：{e}")))?;
    catalog
        .get(b"Pages")
        .and_then(|o| o.as_reference())
        .map_err(|_| AppError::parse_failed("PDF 缺少 Pages 根节点"))
}

fn rebuild_page_tree(doc: &mut Document, order: &[ObjectId]) -> Result<(), AppError> {
    let pages_id = pages_root(doc)?;
    let kids: Vec<Object> = order.iter().map(|id| Object::Reference(*id)).collect();
    {
        let root = doc.get_dictionary_mut(pages_id).map_err(|e| AppError::parse_failed(format!("Pages 根节点损坏：{e}")))?;
        root.set("Kids", Object::Array(kids));
        root.set("Count", Object::Integer(order.len() as i64));
        root.remove(b"Parent");
    }
    for id in order {
        if let Ok(d) = doc.get_dictionary_mut(*id) {
            d.set("Parent", Object::Reference(pages_id));
        }
    }
    Ok(())
}

fn check_permutation(order: &[u32], n: usize) -> Result<(), AppError> {
    if order.len() != n {
        return Err(AppError::invalid_argument("重排顺序必须覆盖全部页面"));
    }
    let mut seen = vec![false; n];
    for &p in order {
        let idx = p as usize;
        if idx >= n || seen[idx] {
            return Err(AppError::invalid_argument("重排顺序不是有效排列"));
        }
        seen[idx] = true;
    }
    Ok(())
}

fn merge_pages(doc: &mut Document, order: &mut Vec<ObjectId>, at: usize, source_path: &str, source_pages: Option<&[u32]>, warnings: &mut Vec<String>) -> Result<(), AppError> {
    let ext_bytes = std::fs::read(source_path).map_err(|e| AppError::not_found(format!("无法读取待合并 PDF：{e}")))?;
    reject_encrypted(&ext_bytes)?;
    let mut ext = Document::load_mem(&ext_bytes).map_err(|e| AppError::parse_failed(format!("待合并 PDF 无法解析：{e}")))?;
    flatten_inherited(&mut ext)?;
    let ext_order = page_ids(&ext);
    if ext_order.is_empty() {
        return Err(AppError::invalid_argument("待合并 PDF 没有页面"));
    }
    let _ = &ext_order;
    // 把外部独立页面（含其资源引用）从 ext 中摘出后按新对象号迁移进主文档。
    // renumber_objects_with 会把整份 ext 的对象统一重编号，随后直接搬入主对象表。
    ext.renumber_objects_with(doc.max_id + 1);
    let ext_after = page_ids(&ext);
    for (oid, obj) in ext.objects.into_iter() {
        doc.objects.insert(oid, obj);
    }
    doc.max_id = doc.max_id.max(ext.max_id);
    let at = (at as usize).min(order.len());
    let mut inserted = Vec::new();
    match source_pages {
        None => inserted.extend(ext_after),
        Some(list) => {
            for &p in list {
                if let Some(id) = ext_after.get(p as usize) {
                    if !inserted.contains(id) {
                        inserted.push(*id);
                    }
                }
            }
        }
    }
    for (i, id) in inserted.into_iter().enumerate() {
        order.insert(at + i, id);
    }
    warnings.push("outlinesAdjusted".into());
    Ok(())
}

/// 按顺序应用操作清单，返回新的 PDF 字节与告警。
pub fn apply_ops(bytes: &[u8], ops: &[PageOp]) -> Result<(Vec<u8>, Vec<String>), AppError> {
    reject_encrypted(bytes)?;
    let mut doc = Document::load_mem(bytes).map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    flatten_inherited(&mut doc)?;
    let mut order = page_ids(&doc);
    let mut warnings: Vec<String> = Vec::new();
    if is_signed(bytes) {
        warnings.push("signed".into());
    }
    if has_outlines(&doc) {
        warnings.push("outlinesAdjusted".into());
    }

    for op in ops {
        let n = order.len();
        match op {
            PageOp::Reorder { order: new_order } => {
                check_permutation(new_order, n)?;
                let next: Vec<ObjectId> = new_order.iter().map(|&i| order[i as usize]).collect();
                order = next;
            }
            PageOp::Rotate { pages, delta } => {
                if !matches!(delta, 90 | 180 | 270) {
                    return Err(AppError::invalid_argument("旋转角度只能是 90 / 180 / 270"));
                }
                for &p in pages {
                    let id = *order.get(p as usize).ok_or_else(|| AppError::invalid_argument(format!("旋转页码越界：{p}")))?;
                    let cur = doc
                        .get_dictionary(id)
                        .ok()
                        .and_then(|d| d.get(b"Rotate").ok())
                        .and_then(|o| o.as_i64().ok())
                        .unwrap_or(0);
                    let norm = ((cur + *delta as i64) % 360 + 360) % 360;
                    if let Ok(d) = doc.get_dictionary_mut(id) {
                        d.set("Rotate", Object::Integer(norm));
                    }
                }
            }
            PageOp::Delete { pages } => {
                let mut drop = std::collections::BTreeSet::new();
                for &p in pages {
                    if (p as usize) >= n {
                        return Err(AppError::invalid_argument(format!("删除页码越界：{p}")));
                    }
                    drop.insert(p as usize);
                }
                if drop.len() >= n {
                    return Err(AppError::InvalidArgument {
                        message: "不能删除全部页面".into(),
                        reason: Some("would_delete_all".into()),
                    });
                }
                let mut idx = 0usize;
                order.retain(|_| {
                    let keep = !drop.contains(&idx);
                    idx += 1;
                    keep
                });
            }
            PageOp::Insert { at, source_path, source_pages } => {
                if (*at as usize) > n {
                    return Err(AppError::invalid_argument(format!("插入位置越界：{at}")));
                }
                merge_pages(&mut doc, &mut order, *at as usize, source_path, source_pages.as_deref(), &mut warnings)?;
            }
        }
    }

    rebuild_page_tree(&mut doc, &order)?;
    // 清理不可达对象（旧页树中间节点等）；prune 失败不致命。
    let _ = doc.prune_objects();
    rebuild_page_tree(&mut doc, &order)?;
    // 去掉原始 /Outlines 中可能失效的条目由 prune 自然处理；保留的是仍可达的书签。
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| AppError::save_failed(format!("PDF 写出失败：{e}")))?;
    warnings.sort();
    warnings.dedup();
    Ok((out, warnings))
}

/// 导出选页：按 `pages` 顺序只保留所选页（0 基）。
pub fn extract_pages(bytes: &[u8], pages: &[u32]) -> Result<(Vec<u8>, Vec<String>), AppError> {
    if pages.is_empty() {
        return Err(AppError::invalid_argument("至少选择一页"));
    }
    apply_ops(bytes, &[PageOp::Reorder { order: pages.to_vec() }, PageOp::Delete { pages: Vec::new() }])
        .or_else(|_| {
            // 选页并不要求覆盖全部页：直接构造只含所选页的顺序。
            reject_encrypted(bytes)?;
            let mut doc = Document::load_mem(bytes).map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
            flatten_inherited(&mut doc)?;
            let all = page_ids(&doc);
            if all.is_empty() {
                return Err(AppError::invalid_argument("PDF 没有页面"));
            }
            let mut seen = std::collections::BTreeSet::new();
            let mut order = Vec::new();
            for &p in pages {
                let id = *all.get(p as usize).ok_or_else(|| AppError::invalid_argument(format!("选页越界：{p}")))?;
                if seen.insert(p) {
                    order.push(id);
                }
            }
            let mut warnings = Vec::new();
            if is_signed(bytes) {
                warnings.push("signed".to_string());
            }
            if has_outlines(&doc) {
                warnings.push("outlinesAdjusted".to_string());
            }
            rebuild_page_tree(&mut doc, &order)?;
            let _ = doc.prune_objects();
            rebuild_page_tree(&mut doc, &order)?;
            let mut out = Vec::new();
            doc.save_to(&mut out).map_err(|e| AppError::save_failed(format!("PDF 写出失败：{e}")))?;
            warnings.sort();
            warnings.dedup();
            Ok((out, warnings))
        })
}

/// 输出后抽检：hayro 重新打开、核对页数，并渲染首页 / 末页 / 被操作页。
pub fn post_check(out: &[u8], expected_pages: usize, probe_pages: &[usize]) -> Result<u32, AppError> {
    let arc = Arc::new(out.to_vec());
    let pdf = hayro::hayro_syntax::Pdf::new(arc).map_err(|_| AppError::ParseFailed {
        message: "导出后的 PDF 无法通过校验".into(),
        reason: Some("postCheckFailed".into()),
    })?;
    let count = pdf.pages().len();
    if count != expected_pages {
        return Err(AppError::ParseFailed {
            message: "导出后的 PDF 页数校验失败".into(),
            reason: Some("postCheckFailed".into()),
        });
    }
    let doc = crate::PdfDoc::open(Arc::new(out.to_vec())).map_err(|_| AppError::ParseFailed {
        message: "导出后的 PDF 无法渲染".into(),
        reason: Some("postCheckFailed".into()),
    })?;
    let mut probes: Vec<usize> = vec![0];
    if count > 1 {
        probes.push(count - 1);
    }
    for p in probe_pages {
        if *p < count {
            probes.push(*p);
        }
    }
    probes.sort();
    probes.dedup();
    for p in probes {
        let rendered = doc.render_page(p, 0.3).map_err(|_| AppError::ParseFailed {
            message: format!("导出后的 PDF 第 {} 页渲染校验失败", p + 1),
            reason: Some("postCheckFailed".into()),
        })?;
        if rendered.width == 0 || rendered.height == 0 {
            return Err(AppError::ParseFailed {
                message: "导出后的 PDF 抽检页为空".into(),
                reason: Some("postCheckFailed".into()),
            });
        }
    }
    Ok(count as u32)
}

/// 计算应用操作清单后应有的页数（用于导出后抽检核对）。
pub fn expected_count_from_ops(bytes: &[u8], ops: &[PageOp]) -> Result<usize, AppError> {
    let base = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?
        .get_pages()
        .len();
    let mut n = base as i64;
    for op in ops {
        match op {
            PageOp::Reorder { .. } | PageOp::Rotate { .. } => {}
            PageOp::Delete { pages } => {
                let unique: std::collections::BTreeSet<u32> = pages.iter().copied().collect();
                n -= unique.len() as i64;
            }
            PageOp::Insert { source_path, source_pages, .. } => {
                let ext = std::fs::read(source_path).map_err(|e| AppError::not_found(format!("无法读取待合并 PDF：{e}")))?;
                let ext_n = Document::load_mem(&ext)
                    .map_err(|e| AppError::parse_failed(format!("待合并 PDF 无法解析：{e}")))?
                    .get_pages()
                    .len() as i64;
                let add = match source_pages {
                    None => ext_n,
                    Some(list) => list.iter().copied().collect::<std::collections::BTreeSet<_>>().len() as i64,
                };
                n += add;
            }
        }
    }
    if n <= 0 {
        return Err(AppError::InvalidArgument {
            message: "不能删除全部页面".into(),
            reason: Some("would_delete_all".into()),
        });
    }
    Ok(n as usize)
}

/// 供测试与合并流程复用：生成仅含空白页的简单 PDF。
#[doc(hidden)]
pub fn make_blank_pdf(page_count: usize) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut kids = Vec::new();
    for _ in 0..page_count.max(1) {
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 300.into(), 400.into()],
        });
        kids.push(Object::Reference(page_id));
    }
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
        "Type" => "Pages",
        "Kids" => Object::Array(kids),
        "Count" => page_count.max(1) as i64,
    }));
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog_id);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}