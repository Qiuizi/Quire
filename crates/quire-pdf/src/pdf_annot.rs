//! M3-T2：纯 Rust PDF 批注写回（lopdf）。
//! 仅生成新 PDF：按 /NM 幂等替换 Quire 自身注释，第三方注释保留不动。

use std::collections::BTreeSet;

use lopdf::{dictionary, Document, Object, ObjectId, Stream, StringFormat};
use quire_core::AppError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotInput {
    pub id: String,
    pub kind: String,
    pub color: String,
    pub quote: String,
    #[serde(default)]
    pub note: Option<String>,
    /// 1 基页码。
    #[serde(default)]
    pub page: Option<u32>,
    /// 归一化 [x, y, w, h]，原点左上。
    #[serde(default)]
    pub rects: Vec<[f64; 4]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedAnnot {
    pub id: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotInspect {
    pub encrypted: bool,
    pub signed: bool,
    pub permissions_allow_annots: bool,
    pub export_allowed: bool,
    pub overwrite_allowed: bool,
    pub quire_annotation_count: u32,
    pub third_party_annotation_count: u32,
    pub exportable_count: u32,
    pub skipped: Vec<SkippedAnnot>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotExportStats {
    pub page_count: u32,
    pub written: u32,
    pub removed_previous: u32,
    pub preserved_third_party: u32,
    pub skipped: Vec<SkippedAnnot>,
    pub warnings: Vec<String>,
    /// 含写入注释（或便签）的 1 基页码，用于 hayro 抽检。
    pub pages_with_annotations: Vec<u32>,
}

pub fn utf16be_bom(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + s.len() * 2);
    out.extend_from_slice(&[0xFE, 0xFF]);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_be_bytes());
    }
    out
}

fn pdf_date(iso: &str) -> String {
    let digits: String = iso.chars().filter(|c| c.is_ascii_digit()).take(14).collect();
    if digits.len() == 14 {
        format!("D:{digits}Z")
    } else {
        "D:20260101000000Z".to_string()
    }
}

fn color_rgb(color: &str) -> [f32; 3] {
    match color {
        "amber" => [0.96, 0.72, 0.28],
        "mist" => [0.36, 0.66, 0.88],
        "sage" => [0.45, 0.72, 0.52],
        "lotus" => [0.89, 0.48, 0.56],
        "blue" => [0.28, 0.52, 0.86],
        "rose" => [0.88, 0.42, 0.55],
        _ => [0.96, 0.72, 0.28],
    }
}

fn num(v: f64) -> Object {
    if (v - v.round()).abs() < 1e-6 {
        Object::Integer(v.round() as i64)
    } else {
        Object::Real(v)
    }
}

fn array_rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Object {
    Object::Array(vec![num(x0), num(y0), num(x1), num(y1)])
}

fn decode_pdf_string(obj: &Object) -> String {
    match obj {
        Object::String(bytes, _) => {
            if bytes.starts_with(&[0xFE, 0xFF]) {
                let units: Vec<u16> = bytes[2..]
                    .chunks_exact(2)
                    .map(|c| u16::from_be_bytes([c[0], c[1]]))
                    .collect();
                String::from_utf16_lossy(&units)
            } else if bytes.starts_with(&[0xFF, 0xFE]) {
                let units: Vec<u16> = bytes[2..]
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                String::from_utf16_lossy(&units)
            } else {
                String::from_utf8_lossy(bytes).into_owned()
            }
        }
        _ => String::new(),
    }
}

fn nm_of(dict: &lopdf::Dictionary) -> Option<String> {
    dict.get(b"NM").ok().map(decode_pdf_string)
}

fn annots_vec(doc: &Document, page_id: ObjectId) -> Vec<Object> {
    let Some(page) = doc.get_dictionary(page_id).ok() else {
        return Vec::new();
    };
    let Some(obj) = page.get(b"Annots").ok() else {
        return Vec::new();
    };
    match obj {
        Object::Array(a) => a.clone(),
        Object::Reference(oid) => match doc.get_object(*oid) {
            Ok(Object::Array(a)) => a.clone(),
            _ => Vec::new(),
        },
        _ => Vec::new(),
    }
}

fn set_page_annots(doc: &mut Document, page_id: ObjectId, annots: Vec<Object>) {
    let indirect = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|p| p.get(b"Annots").ok())
        .and_then(|o| o.as_reference().ok());
    if let Some(aid) = indirect {
        if matches!(doc.get_object(aid), Ok(Object::Array(_))) {
            doc.objects.insert(aid, Object::Array(annots));
            return;
        }
    }
    if let Ok(page) = doc.get_dictionary_mut(page_id) {
        page.set("Annots", Object::Array(annots));
    }
}

fn count_third_party(doc: &Document) -> u32 {
    let mut count = 0;
    for page_id in doc.get_pages().into_values() {
        for obj in annots_vec(doc, page_id) {
            let nm = match &obj {
                Object::Reference(oid) => doc
                    .get_dictionary(*oid)
                    .ok()
                    .and_then(nm_of),
                Object::Dictionary(d) => nm_of(d),
                _ => None,
            };
            if !nm.as_deref().is_some_and(|n| n.starts_with("quire-ann-")) {
                count += 1;
            }
        }
    }
    count
}

fn clean_quire_annots(doc: &mut Document) -> u32 {
    let mut removed = 0;
    let pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
    for page_id in pages {
        let annots = annots_vec(doc, page_id);
        let mut kept = Vec::with_capacity(annots.len());
        for obj in annots {
            let (is_quire, oid) = match &obj {
                Object::Reference(oid) => {
                    let is_q = doc
                        .get_dictionary(*oid)
                        .ok()
                        .and_then(nm_of)
                        .is_some_and(|n| n.starts_with("quire-ann-"));
                    (is_q, Some(*oid))
                }
                Object::Dictionary(d) => (
                    nm_of(d).is_some_and(|n| n.starts_with("quire-ann-")),
                    None,
                ),
                _ => (false, None),
            };
            if is_quire {
                removed += 1;
                if let Some(oid) = oid {
                    doc.objects.remove(&oid);
                }
            } else {
                kept.push(obj);
            }
        }
        set_page_annots(doc, page_id, kept);
    }
    removed
}

fn page_inherited(doc: &Document, page_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = Some(page_id);
    let mut guard = 0;
    while let Some(id) = current {
        guard += 1;
        if guard > 64 {
            break;
        }
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(v) = dict.get(key) {
            return Some(v.clone());
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|o| o.as_reference().ok());
    }
    None
}

fn rect_from_obj(doc: &Document, obj: &Object) -> Option<[f64; 4]> {
    let obj = match obj {
        Object::Reference(r) => doc.get_object(*r).ok()?,
        other => other,
    };
    let arr = obj.as_array().ok()?;
    if arr.len() != 4 {
        return None;
    }
    let read = |o: &Object| -> Option<f64> {
        match o {
            Object::Integer(i) => Some(*i as f64),
            Object::Real(f) => Some(*f as f64),
            _ => None,
        }
    };
    let a = read(&arr[0])?;
    let b = read(&arr[1])?;
    let c = read(&arr[2])?;
    let d = read(&arr[3])?;
    Some([a.min(c), b.min(d), a.max(c), b.max(d)])
}

struct PageGeom {
    crop: [f64; 4],
    rotate: u16,
}

fn page_geom(doc: &Document, page_id: ObjectId) -> Option<PageGeom> {
    let crop = page_inherited(doc, page_id, b"CropBox")
        .and_then(|o| rect_from_obj(doc, &o))
        .or_else(|| {
            page_inherited(doc, page_id, b"MediaBox").and_then(|o| rect_from_obj(doc, &o))
        })?;
    let rotate = page_inherited(doc, page_id, b"Rotate")
        .and_then(|o| match o {
            Object::Integer(i) => Some(i),
            Object::Real(f) => Some(f as i64),
            _ => None,
        })
        .map(|r| (((r % 360) + 360) % 360) as u16)
        .filter(|r| matches!(r, 0 | 90 | 180 | 270))
        .unwrap_or(0);
    Some(PageGeom { crop, rotate })
}

/// 把显示框归一化矩形映射到 PDF 用户空间（左下原点），返回 (x0,y0,x1,y1)。
fn map_rect(geom: &PageGeom, r: [f64; 4]) -> (f64, f64, f64, f64) {
    let [cl, cb, cr, ct] = geom.crop;
    let cw = (cr - cl).max(0.0);
    let ch = (ct - cb).max(0.0);
    let (disp_w, disp_h) = if matches!(geom.rotate, 90 | 270) {
        (ch, cw)
    } else {
        (cw, ch)
    };
    let x = r[0].clamp(0.0, 1.0);
    let y = r[1].clamp(0.0, 1.0);
    let w = r[2].clamp(0.0, 1.0);
    let h = r[3].clamp(0.0, 1.0);
    let mut left = x * disp_w;
    let mut top = y * disp_h;
    let right = (x + w) * disp_w;
    let bottom = (y + h) * disp_h;
    if left > right {
        left = right;
    }
    if top > bottom {
        top = bottom;
    }
    let to_pdf = |px: f64, py: f64| -> (f64, f64) {
        match geom.rotate {
            90 => (cr - py, cb + px),
            180 => (cr - px, ct - py),
            270 => (cl + py, ct - px),
            _ => (cl + px, ct - py),
        }
    };
    let pts = [
        to_pdf(left, top),
        to_pdf(right, top),
        to_pdf(left, bottom),
        to_pdf(right, bottom),
    ];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (px, py) in pts {
        min_x = min_x.min(px);
        min_y = min_y.min(py);
        max_x = max_x.max(px);
        max_y = max_y.max(py);
    }
    (min_x, min_y, max_x, max_y)
}

#[derive(Debug, Clone)]
struct Prepared {
    input: PdfAnnotInput,
    page: u32,
    rects: Vec<(f64, f64, f64, f64)>,
    bbox: (f64, f64, f64, f64),
}

/// 检查每条批注是否可写；返回可选集合与 skipped。
fn prepare(
    entries: &[PdfAnnotInput],
    page_geoms: &std::collections::BTreeMap<u32, PageGeom>,
) -> (Vec<Prepared>, Vec<SkippedAnnot>) {
    let mut ok = Vec::new();
    let mut skipped = Vec::new();
    for a in entries {
        if a.kind == "area" {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "areaNotSupported".into(),
            });
            continue;
        }
        if !matches!(a.kind.as_str(), "highlight" | "underline" | "strikeout" | "note") {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "unsupportedKind".into(),
            });
            continue;
        }
        let Some(page) = a.page.filter(|p| *p >= 1) else {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "missingAnchor".into(),
            });
            continue;
        };
        let Some(geom) = page_geoms.get(&page) else {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "pageOutOfRange".into(),
            });
            continue;
        };
        if a.rects.is_empty() {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "noRects".into(),
            });
            continue;
        }
        let mapped: Vec<(f64, f64, f64, f64)> =
            a.rects.iter().map(|r| map_rect(geom, *r)).collect();
        let mut bbox = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for r in &mapped {
            bbox.0 = bbox.0.min(r.0);
            bbox.1 = bbox.1.min(r.1);
            bbox.2 = bbox.2.max(r.2);
            bbox.3 = bbox.3.max(r.3);
        }
        if !bbox.0.is_finite()
            || bbox.2 <= bbox.0
            || bbox.3 <= bbox.1
            || a.id.is_empty()
        {
            skipped.push(SkippedAnnot {
                id: a.id.clone(),
                reason: "noRects".into(),
            });
            continue;
        }
        ok.push(Prepared {
            input: a.clone(),
            page,
            rects: mapped,
            bbox,
        });
    }
    (ok, skipped)
}

pub fn permissions_allow_annots(bytes: &[u8]) -> bool {
    match Document::load_mem(bytes) {
        Ok(doc) => match doc.get_encrypted() {
            Ok(dict) => match dict.get(b"P") {
                Ok(o) => match o.as_i64() {
                    Ok(p) => (p & 32) != 0,
                    Err(_) => false,
                },
                Err(_) => false,
            },
            Err(_) => true,
        },
        Err(_) => true,
    }
}

pub fn inspect(bytes: &[u8], entries: &[PdfAnnotInput]) -> Result<PdfAnnotInspect, AppError> {
    let encrypted = crate::page_ops::is_encrypted(bytes)
        || bytes.windows(8).any(|w| w == b"/Encrypt");
    let signed = crate::page_ops::is_signed(bytes);
    let permissions_allow_annots = if encrypted {
        permissions_allow_annots(bytes)
    } else {
        true
    };
    let doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    let third_party = count_third_party(&doc);
    let mut geoms = std::collections::BTreeMap::new();
    for (num, id) in doc.get_pages() {
        if let Some(g) = page_geom(&doc, id) {
            geoms.insert(num, g);
        }
    }
    let (ok, skipped) = prepare(entries, &geoms);
    let (export_allowed, reason) = if encrypted {
        (false, Some("encrypted".to_string()))
    } else if !permissions_allow_annots {
        (false, Some("annotationPermissionDenied".to_string()))
    } else if signed {
        (true, Some("signed".to_string()))
    } else {
        (true, None)
    };
    Ok(PdfAnnotInspect {
        encrypted,
        signed,
        permissions_allow_annots,
        export_allowed,
        overwrite_allowed: false,
        quire_annotation_count: entries.len() as u32,
        third_party_annotation_count: third_party,
        exportable_count: ok.len() as u32,
        skipped,
        reason,
    })
}

fn make_ap(
    doc: &mut Document,
    kind: &str,
    rgb: [f32; 3],
    rects: &[(f64, f64, f64, f64)],
    bbox: (f64, f64, f64, f64),
) -> ObjectId {
    let bw = (bbox.2 - bbox.0).max(1.0);
    let bh = (bbox.3 - bbox.1).max(1.0);
    let mut content = String::new();
    let mut resources = dictionary! {};
    if kind == "highlight" {
        let gs = dictionary! {
            "Type" => "ExtGState",
            "BM" => "Multiply",
            "ca" => 0.4_f32,
            "CA" => 0.4_f32,
        };
        resources.set(
            "ExtGState",
            Object::Dictionary(dictionary! { "GS0" => Object::Dictionary(gs) }),
        );
        content.push_str("q /GS0 gs\n");
        content.push_str(&format!(
            "{} {} {} rg\n",
            rgb[0], rgb[1], rgb[2]
        ));
        for (x0, y0, x1, y1) in rects {
            content.push_str(&format!(
                "{} {} {} {} re\n",
                x0 - bbox.0,
                y0 - bbox.1,
                (x1 - x0).max(0.1),
                (y1 - y0).max(0.1)
            ));
        }
        content.push_str("f Q\n");
    } else {
        content.push_str(&format!(
            "q {} {} {} RG 1.2 w\n",
            rgb[0], rgb[1], rgb[2]
        ));
        for (x0, y0, x1, y1) in rects {
            let lx0 = x0 - bbox.0;
            let lx1 = x1 - bbox.0;
            let h = (y1 - y0).max(0.5);
            let ly = if kind == "strikeout" {
                (y0 - bbox.1) + h * 0.5
            } else {
                (y0 - bbox.1) + h * 0.12
            };
            content.push_str(&format!("{lx0} {ly} m {lx1} {ly} l S\n"));
        }
        content.push_str("Q\n");
    }
    let stream = Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "FormType" => 1,
            "BBox" => array_rect(0.0, 0.0, bw, bh),
            "Resources" => Object::Dictionary(resources),
        },
        content.into_bytes(),
    );
    doc.add_object(stream)
}

fn build_annotation(
    doc: &mut Document,
    a: &Prepared,
    author: &str,
    date: &str,
    page_id: ObjectId,
) -> Object {
    let rgb = color_rgb(&a.input.color);
    let subtype = match a.input.kind.as_str() {
        "highlight" => "Highlight",
        "underline" => "Underline",
        "strikeout" => "StrikeOut",
        _ => "Text",
    };
    let contents = a
        .input
        .note
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| a.input.quote.clone());
    let mut dict = dictionary! {
        "Type" => "Annot",
        "Subtype" => subtype,
        "Rect" => array_rect(a.bbox.0, a.bbox.1, a.bbox.2, a.bbox.3),
        "C" => Object::Array(vec![num(rgb[0] as f64), num(rgb[1] as f64), num(rgb[2] as f64)]),
        "F" => 4,
        "NM" => Object::String(
            format!("quire-ann-{}", a.input.id).into_bytes(),
            StringFormat::Literal,
        ),
        "T" => Object::String(utf16be_bom(author), StringFormat::Hexadecimal),
        "Contents" => Object::String(utf16be_bom(&contents), StringFormat::Hexadecimal),
        "M" => Object::String(date.as_bytes().to_vec(), StringFormat::Literal),
        "P" => Object::Reference(page_id),
        "DA" => Object::String(b"0 g".to_vec(), StringFormat::Literal),
    };
    if a.input.kind == "note" {
        dict.set("Name", Object::Name(b"Note".to_vec()));
    } else {
        let mut quads = Vec::new();
        for (x0, y0, x1, y1) in &a.rects {
            quads.push(num(*x0));
            quads.push(num(*y1));
            quads.push(num(*x1));
            quads.push(num(*y1));
            quads.push(num(*x0));
            quads.push(num(*y0));
            quads.push(num(*x1));
            quads.push(num(*y0));
        }
        dict.set("QuadPoints", Object::Array(quads));
        if a.input.kind == "highlight" {
            dict.set("CA", 0.4_f32);
        }
        let ap_id = make_ap(doc, &a.input.kind, rgb, &a.rects, a.bbox);
        dict.set(
            "AP",
            Object::Dictionary(dictionary! { "N" => Object::Reference(ap_id) }),
        );
    }
    let id = doc.add_object(Object::Dictionary(dict));
    Object::Reference(id)
}

/// 只写内存副本；校验与落盘由调用方负责。
pub fn apply_annotations(
    bytes: &[u8],
    entries: &[PdfAnnotInput],
    ids: Option<&[String]>,
    author: &str,
    now_iso: &str,
) -> Result<(Vec<u8>, PdfAnnotExportStats), AppError> {
    if crate::page_ops::is_encrypted(bytes) || bytes.windows(8).any(|w| w == b"/Encrypt") {
        return Err(AppError::UnsupportedFormat {
            message: "加密 PDF 不支持写入批注".into(),
            reason: Some("encrypted".into()),
        });
    }
    let mut doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    let pages = doc.get_pages();
    let page_count = pages.len() as u32;
    let mut geoms = std::collections::BTreeMap::new();
    for (num, id) in &pages {
        if let Some(g) = page_geom(&doc, *id) {
            geoms.insert(*num, g);
        }
    }

    let mut skipped: Vec<SkippedAnnot> = Vec::new();
    let selected: Vec<PdfAnnotInput> = match ids {
        Some(list) => {
            let set: BTreeSet<&str> = list.iter().map(|s| s.as_str()).collect();
            let mut chosen: Vec<PdfAnnotInput> = entries
                .iter()
                .filter(|e| set.contains(e.id.as_str()))
                .cloned()
                .collect();
            for id in &set {
                if !entries.iter().any(|e| e.id == *id) {
                    chosen.push(PdfAnnotInput {
                        id: (*id).to_string(),
                        kind: "unknown".into(),
                        color: String::new(),
                        quote: String::new(),
                        note: None,
                        page: None,
                        rects: vec![],
                    });
                }
            }
            chosen
        }
        None => entries.to_vec(),
    };
    let (prepared, mut prep_skipped) = prepare(&selected, &geoms);
    skipped.append(&mut prep_skipped);

    let removed_previous = clean_quire_annots(&mut doc);
    let preserved_third_party = count_third_party(&doc);
    let date = pdf_date(now_iso);
    let mut pages_with_annotations: BTreeSet<u32> = BTreeSet::new();
    let mut per_page: std::collections::BTreeMap<u32, Vec<&Prepared>> = Default::default();
    for a in &prepared {
        per_page.entry(a.page).or_default().push(a);
    }
    let mut written = 0u32;
    for (page_num, items) in per_page {
        let Some(page_id) = pages.get(&page_num).copied() else {
            for it in items {
                skipped.push(SkippedAnnot {
                    id: it.input.id.clone(),
                    reason: "pageOutOfRange".into(),
                });
            }
            continue;
        };
        let mut annots = annots_vec(&doc, page_id);
        for item in items {
            let obj = build_annotation(&mut doc, item, author, &date, page_id);
            annots.push(obj);
            written += 1;
            pages_with_annotations.insert(page_num);
        }
        set_page_annots(&mut doc, page_id, annots);
    }

    let mut warnings: Vec<String> = Vec::new();
    if crate::page_ops::is_signed(bytes) {
        warnings.push("signed".into());
    }
    if skipped.iter().any(|s| s.reason == "areaNotSupported") {
        warnings.push("areaSkipped".into());
    }
    for s in &skipped {
        if s.reason != "areaNotSupported" && !warnings.contains(&s.reason) {
            warnings.push(s.reason.clone());
        }
    }
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| AppError::save_failed(format!("PDF 写出失败：{e}")))?;
    Ok((
        out,
        PdfAnnotExportStats {
            page_count,
            written,
            removed_previous,
            preserved_third_party,
            skipped,
            warnings,
            pages_with_annotations: pages_with_annotations.into_iter().collect(),
        },
    ))
}

pub fn count_quire_annots(bytes: &[u8]) -> Result<u32, AppError> {
    let doc = Document::load_mem(bytes)
        .map_err(|e| AppError::parse_failed(format!("PDF 无法解析：{e}")))?;
    let mut n = 0;
    for page_id in doc.get_pages().into_values() {
        for obj in annots_vec(&doc, page_id) {
            let nm = match &obj {
                Object::Reference(oid) => doc.get_dictionary(*oid).ok().and_then(nm_of),
                Object::Dictionary(d) => nm_of(d),
                _ => None,
            };
            if nm.as_deref().is_some_and(|s| s.starts_with("quire-ann-")) {
                n += 1;
            }
        }
    }
    Ok(n)
}

/// 写后校验：lopdf 页数 / quire 数 / 第三方数，hayro 渲染首页、末页与含注释页（上限 max_probe）。
pub fn validate_output(
    out: &[u8],
    expected_pages: u32,
    expected_written: u32,
    expected_third_party: u32,
    probe_pages: &[u32],
    max_probe: usize,
) -> Result<(), AppError> {
    let fail = |msg: String| AppError::pdf_annotation_validation_failed(msg);
    let doc = Document::load_mem(out).map_err(|e| fail(format!("导出的 PDF 无法重新解析：{e}")))?;
    if doc.get_pages().len() as u32 != expected_pages {
        return Err(fail("导出后的 PDF 页数校验失败".into()));
    }
    let quire_count = count_quire_annots(out).map_err(|e| fail(format!("批注计数失败：{e}")))?;
    if quire_count != expected_written {
        return Err(fail(format!(
            "导出后的 Quire 批注数量不符：期望 {expected_written}，实际 {quire_count}"
        )));
    }
    let third = count_third_party(&doc);
    if third != expected_third_party {
        return Err(fail("导出后的第三方批注数量发生变化".into()));
    }
    let pdf = crate::PdfDoc::open(std::sync::Arc::new(out.to_vec()))
        .map_err(|_| fail("导出的 PDF 无法渲染".into()))?;
    let mut probes: Vec<usize> = vec![];
    if expected_pages > 0 {
        probes.push(0);
        probes.push(expected_pages as usize - 1);
    }
    for p in probe_pages {
        if *p >= 1 && *p <= expected_pages {
            probes.push(*p as usize - 1);
        }
    }
    probes.sort();
    probes.dedup();
    probes.truncate(max_probe.max(1));
    for p in probes {
        let rendered = pdf
            .render_page(p, 0.3)
            .map_err(|_| fail(format!("导出后的 PDF 第 {} 页渲染校验失败", p + 1)))?;
        if rendered.width == 0 || rendered.height == 0 {
            return Err(fail("导出后的 PDF 抽检页为空".into()));
        }
    }
    Ok(())
}