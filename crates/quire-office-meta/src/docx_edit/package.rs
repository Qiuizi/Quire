//! DOCX 包重写与写前安全门（zip 字节透传 / XML 校验 / 关系校验 / 回读校验）。

use std::collections::BTreeSet;
use std::io::{Cursor, Read, Write};

use quick_xml::events::Event;
use quire_core::AppError;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use super::numbering::NumberingSet;
use super::parse::{parse_document_full, StyleSet};
use super::DocxBlock;
use crate::limits::OfficeLimits;
use crate::zip_util::{open_zip, xml_reader};

fn map_zip_err(e: impl std::fmt::Display) -> AppError {
    AppError::docx_validation_failed(format!("DOCX 包处理失败：{e}"))
}

pub const PART_DOCUMENT: &str = "word/document.xml";
pub const PART_RELS: &str = "word/_rels/document.xml.rels";
pub const PART_NUMBERING: &str = "word/numbering.xml";
pub const PART_CONTENT_TYPES: &str = "[Content_Types].xml";

/// 本次保存允许改动的部件集合（v0.4.0 B4）。
///
/// 不在集合内的条目必须数量、顺序、压缩字节逐字节一致；
/// `added` 只允许出现在 zip 末尾（新建部件）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AllowedChanges {
    parts: BTreeSet<String>,
    added: BTreeSet<String>,
}

impl AllowedChanges {
    /// 默认：只有 `word/document.xml`。
    pub fn document_only() -> Self {
        let mut a = Self::default();
        a.parts.insert(PART_DOCUMENT.to_string());
        a
    }

    /// 允许修改一个已有部件。
    pub fn allow(&mut self, name: &str) -> &mut Self {
        self.parts.insert(name.to_string());
        self
    }

    /// 允许在 zip 末尾新建一个部件。
    pub fn allow_new(&mut self, name: &str) -> &mut Self {
        self.added.insert(name.to_string());
        self
    }

    pub fn contains(&self, name: &str) -> bool {
        self.parts.contains(name) || self.added.contains(name)
    }

    pub fn is_added(&self, name: &str) -> bool {
        self.added.contains(name)
    }

    pub fn added_parts(&self) -> &BTreeSet<String> {
        &self.added
    }

    pub fn parts(&self) -> &BTreeSet<String> {
        &self.parts
    }
}

/// 待写入包的替换部件（已有部件改内容）与新建部件（追加在末尾）。
#[derive(Default)]
pub struct PackageParts<'a> {
    pub document_xml: &'a [u8],
    pub replacements: Vec<(&'a str, Vec<u8>)>,
    pub additions: Vec<(&'a str, Vec<u8>)>,
}

/// 只重新生成 word/document.xml；其余条目按原始压缩字节与顺序 raw_copy_file 透传。
pub fn build_package(
    original_bytes: &[u8],
    new_document_xml: &[u8],
    limits: &OfficeLimits,
) -> Result<Vec<u8>, AppError> {
    let parts = PackageParts {
        document_xml: new_document_xml,
        ..Default::default()
    };
    build_package_with(original_bytes, &parts, limits)
}

/// 按允许改动集合重写包：已有条目保持原始顺序；被替换的部件按原压缩方式重写；新建部件追加在末尾。
pub fn build_package_with(
    original_bytes: &[u8],
    parts: &PackageParts<'_>,
    limits: &OfficeLimits,
) -> Result<Vec<u8>, AppError> {
    let mut archive = open_zip(original_bytes, limits)?;
    let len = archive.len();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut found_doc = false;
    for i in 0..len {
        let file = archive.by_index_raw(i).map_err(map_zip_err)?;
        let name = file.name().to_string();
        let replacement: Option<&[u8]> = if name == PART_DOCUMENT {
            Some(parts.document_xml)
        } else {
            parts
                .replacements
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, data)| data.as_slice())
        };
        if let Some(data) = replacement {
            if name == PART_DOCUMENT {
                found_doc = true;
            }
            let opts = SimpleFileOptions::default().compression_method(file.compression());
            let opts = match file.last_modified() {
                Some(t) => opts.last_modified_time(t),
                None => opts,
            };
            writer.start_file(name.as_str(), opts).map_err(map_zip_err)?;
            writer.write_all(data).map_err(map_zip_err)?;
        } else {
            writer.raw_copy_file(file).map_err(map_zip_err)?;
        }
    }
    if !found_doc {
        return Err(AppError::parse_failed("DOCX 缺少 word/document.xml"));
    }
    for (name, data) in &parts.additions {
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        writer.start_file(*name, opts).map_err(map_zip_err)?;
        writer.write_all(data).map_err(map_zip_err)?;
    }
    let cursor = writer.finish().map_err(map_zip_err)?;
    Ok(cursor.into_inner())
}

fn raw_entries(bytes: &[u8], limits: &OfficeLimits) -> Result<Vec<(String, Vec<u8>)>, AppError> {
    let mut archive = open_zip(bytes, limits)?;
    let len = archive.len();
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let mut entry = archive.by_index_raw(i).map_err(map_zip_err)?;
        let name = entry.name().to_string();
        let mut raw = Vec::new();
        entry.read_to_end(&mut raw).map_err(map_zip_err)?;
        out.push((name, raw));
    }
    Ok(out)
}

fn read_all_entries(bytes: &[u8], limits: &OfficeLimits) -> Result<Vec<(String, Vec<u8>)>, AppError> {
    let mut archive = open_zip(bytes, limits)?;
    let len = archive.len();
    let mut out = Vec::with_capacity(len);
    let mut total: u64 = 0;
    for i in 0..len {
        let mut entry = archive.by_index(i).map_err(map_zip_err)?;
        let name = entry.name().to_string();
        let mut data = Vec::new();
        let cap = limits.max_entry_uncompressed.min(limits.max_total_uncompressed);
        entry
            .by_ref()
            .take(cap.saturating_add(1))
            .read_to_end(&mut data)
            .map_err(|e| AppError::docx_validation_failed(format!("DOCX 条目 {name} CRC/解压校验失败：{e}")))?;
        if data.len() as u64 > cap {
            return Err(AppError::docx_validation_failed(format!("DOCX 条目 {name} 超过大小上限")));
        }
        total += data.len() as u64;
        if total > limits.max_total_uncompressed {
            return Err(AppError::docx_validation_failed("DOCX 解压总量超过上限"));
        }
        out.push((name, data));
    }
    Ok(out)
}

pub fn validate_xml_well_formed(xml: &[u8], limits: &OfficeLimits) -> Result<(), AppError> {
        let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut stack: Vec<Vec<u8>> = Vec::new();
    loop {
        buf.clear();
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| fail_msg(format!("document.xml 不是良构 XML：{e}")))?;
        match ev {
            Event::Start(e) => {
                stack.push(e.name().as_ref().to_vec());
                if stack.len() > limits.max_xml_depth {
                    return Err(fail_msg("document.xml 嵌套深度超限"));
                }
            }
            Event::Empty(e) => {
                if stack.len() + 1 > limits.max_xml_depth {
                    return Err(fail_msg("document.xml 嵌套深度超限"));
                }
                let _ = e;
            }
            Event::End(e) => {
                let name = e.name().as_ref().to_vec();
                match stack.pop() {
                    Some(open) if open == name => {}
                    _ => return Err(fail_msg("document.xml 标签未正确配对")),
                }
            }
            Event::Eof => break,
            Event::DocType(_) => {}
            _ => {}
        }
    }
    if !stack.is_empty() {
        return Err(fail_msg("document.xml 存在未闭合标签"));
    }
    Ok(())
}

fn fail_msg(msg: impl Into<String>) -> AppError {
    AppError::docx_validation_failed(msg.into())
}

fn validate_relationships(
    doc_xml: &[u8],
    rels_xml: &[u8],
    limits: &OfficeLimits,
) -> Result<(), AppError> {
        let mut referenced: BTreeSet<String> = BTreeSet::new();
    {
        let mut reader = xml_reader(doc_xml);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let ev = reader.read_event_into(&mut buf).map_err(|e| fail_msg(e.to_string()))?;
            match ev {
                Event::Start(e) | Event::Empty(e) => {
                    for a in e.attributes().flatten() {
                        let key = a.key.as_ref();
                        if key == b"r:id" {
                            if let Ok(v) = a.unescape_value() {
                                referenced.insert(v.into_owned());
                            }
                        }
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
    }
    let mut defined: BTreeSet<String> = BTreeSet::new();
    {
        let mut reader = xml_reader(rels_xml);
        let mut buf = Vec::new();
        let mut depth = 0usize;
        loop {
            buf.clear();
            let ev = reader.read_event_into(&mut buf).map_err(|e| fail_msg(e.to_string()))?;
            if matches!(&ev, Event::Start(_)) {
                depth += 1;
                if depth > limits.max_xml_depth {
                    return Err(fail_msg("document.xml.rels 嵌套过深"));
                }
            }
            match ev {
                Event::Start(e) | Event::Empty(e) => {
                    if e.name().local_name().as_ref() == b"Relationship" {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"Id" {
                                if let Ok(v) = a.unescape_value() {
                                    defined.insert(v.into_owned());
                                }
                            }
                        }
                    }
                }
                Event::End(_) => depth = depth.saturating_sub(1),
                Event::Eof => break,
                _ => {}
            }
        }
    }
    for id in referenced {
        if !defined.contains(&id) {
            return Err(fail_msg(format!("document.xml 引用了不存在的 r:id：{id}")));
        }
    }
    Ok(())
}

fn fail_docx(msg: impl Into<String>) -> AppError {
    AppError::docx_validation_failed(msg.into())
}

#[allow(clippy::too_many_arguments)]
pub fn validate_package(
    original_bytes: &[u8],
    output_bytes: &[u8],
    new_document_xml: &[u8],
    expected_blocks: &[DocxBlock],
    original_blocks: &[DocxBlock],
    changed_indices: &BTreeSet<u32>,
    styles: &StyleSet,
    limits: &OfficeLimits,
    allowed: &AllowedChanges,
) -> Result<(), AppError> {
    // 1) zip 完整性：已有条目数量与顺序不变；不在允许改动集合内的条目压缩字节逐字节一致；
    //    新增部件只允许出现在 zip 末尾且必须已登记在 allowed.added。
    let orig_raw = raw_entries(original_bytes, limits)?;
    let out_raw = raw_entries(output_bytes, limits)?;
    if out_raw.len() < orig_raw.len() {
        return Err(fail_msg("输出 zip 条目数少于原包"));
    }
    for ((on, ob), (nn, nb)) in orig_raw.iter().zip(out_raw.iter()) {
        if on != nn {
            return Err(fail_msg(format!("zip 条目顺序发生变化：{on} -> {nn}")));
        }
        if !allowed.contains(on) && ob != nb {
            return Err(fail_msg(format!("未允许改动的条目 {on} 压缩字节未逐字节透传")));
        }
    }
    let mut seen_added: BTreeSet<String> = BTreeSet::new();
    for (nn, _) in out_raw.iter().skip(orig_raw.len()) {
        if !allowed.is_added(nn) {
            return Err(fail_msg(format!("出现未允许新增的部件：{nn}")));
        }
        if !seen_added.insert(nn.clone()) {
            return Err(fail_msg(format!("新增部件重复：{nn}")));
        }
    }
    for expected in allowed.added_parts() {
        if !seen_added.contains(expected) {
            return Err(fail_msg(format!("缺少应新建的部件：{expected}")));
        }
    }
    let out_entries = read_all_entries(output_bytes, limits)?;
    let mut doc_found = false;
    let mut has_ct = false;
    let mut has_rels = false;
    let mut rels_xml: Option<Vec<u8>> = None;
    let mut ct_xml: Option<Vec<u8>> = None;
    let mut numbering_xml: Option<Vec<u8>> = None;
    for (name, data) in &out_entries {
        match name.as_str() {
            "[Content_Types].xml" => {
                has_ct = true;
                ct_xml = Some(data.clone());
            }
            "word/_rels/document.xml.rels" => {
                has_rels = true;
                rels_xml = Some(data.clone());
            }
            "word/numbering.xml" => {
                numbering_xml = Some(data.clone());
            }
            "word/document.xml" => {
                doc_found = true;
                if data.as_slice() != new_document_xml {
                    return Err(fail_msg("word/document.xml 回读字节与预期不一致"));
                }
            }
            _ => {}
        }
    }
    if !doc_found {
        return Err(fail_msg("输出缺少 word/document.xml"));
    }
    if !has_ct {
        return Err(fail_msg("输出缺少 [Content_Types].xml"));
    }
    if !has_rels {
        return Err(fail_msg("输出缺少 word/_rels/document.xml.rels"));
    }
    // 1b) 允许改动的 XML 部件也必须良构。
    validate_xml_well_formed(new_document_xml, limits)?;
    let rels_bytes = rels_xml.unwrap();
    validate_xml_well_formed(&rels_bytes, limits)?;
    if allowed.contains("[Content_Types].xml") {
        if let Some(ct) = &ct_xml {
            validate_xml_well_formed(ct, limits)?;
        }
    }
    if let Some(num) = &numbering_xml {
        if allowed.contains("word/numbering.xml") {
            validate_xml_well_formed(num, limits)?;
        }
    }
    // 3) 关系校验。
    validate_relationships(new_document_xml, &rels_bytes, limits)?;
    // 3b) 列表校验：document.xml 中的每个 numPr/numId 都能在 numbering.xml 中找到，
    //     且 numbering.xml 已在 [Content_Types].xml 与 rels 中登记。
    let numbering_set = NumberingSet::parse(numbering_xml.as_deref());
    let num_ids = collect_num_ids(new_document_xml, limits)?;
    if !num_ids.is_empty() {
        if numbering_xml.is_none() {
            return Err(fail_msg("文档引用了列表编号但缺少 word/numbering.xml"));
        }
        for id in &num_ids {
            if !numbering_set.nums.contains_key(id) {
                return Err(fail_msg(format!(
                    "numPr 引用的 numId {id} 不在 numbering.xml 中"
                )));
            }
        }
        let ct_text = String::from_utf8_lossy(ct_xml.as_deref().unwrap_or_default()).to_lowercase();
        if !ct_text.contains("/word/numbering.xml") {
            return Err(fail_msg("word/numbering.xml 未在 [Content_Types].xml 登记"));
        }
        if !String::from_utf8_lossy(&rels_bytes).contains("relationships/numbering") {
            return Err(fail_msg("word/numbering.xml 未在 document.xml.rels 登记"));
        }
    }
    // 3c) 超链接锚点：w:anchor 必须指向文档中存在的书签。
    validate_hyperlink_anchors(new_document_xml, limits)?;
    // 4) 回读：全部段落 == 会话预期；未改段落 == 原文。
    let parsed = parse_document_full(
        new_document_xml,
        styles,
        numbering_xml.as_deref(),
        Some(&rels_bytes),
        limits,
        false,
    )?;
    if parsed.blocks.len() != expected_blocks.len() {
        return Err(fail_msg("回读段落数量与会话不一致"));
    }
    for (got, exp) in parsed.blocks.iter().zip(expected_blocks.iter()) {
        if got.paragraph_index != exp.paragraph_index
            || got.text != exp.text
            || got.style_id != exp.style_id
            || got.runs != exp.runs
            || got.paragraph_format != exp.paragraph_format
            || got.list != exp.list
        {
            return Err(fail_msg(format!(
                "回读段落 {} 内容或属性与预期不一致",
                exp.paragraph_index
            )));
        }
        if exp.paragraph_index != 0 && exp.paragraph_index > 0 {
            let idx = exp.paragraph_index as usize;
            if idx >= original_blocks.len() {
                return Err(fail_msg("回读段落序号越界"));
            }
        }
    }
    for b in expected_blocks {
        if !changed_indices.contains(&b.paragraph_index) {
            let idx = b.paragraph_index as usize;
            if idx >= original_blocks.len() || original_blocks[idx] != *b {
                return Err(fail_msg(format!(
                    "未改段落 {} 回读与原文不一致",
                    b.paragraph_index
                )));
            }
        }
    }
    Ok(())
}
/// 收集 document.xml 中所有 `w:numPr/w:numId` 的非零值。
fn collect_num_ids(xml: &[u8], limits: &OfficeLimits) -> Result<BTreeSet<String>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut num_pr_depth: Option<usize> = None;
    let mut out = BTreeSet::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(|e| {
            AppError::docx_validation_failed(format!("document.xml XML 解析失败：{e}"))
        })?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                if depth > limits.max_xml_depth {
                    return Err(AppError::docx_validation_failed("XML 嵌套过深"));
                }
                let local = e.name().local_name();
                match local.as_ref() {
                    b"numPr" => num_pr_depth = Some(depth),
                    b"numId" if num_pr_depth.is_some() => {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"val" {
                                if let Ok(v) = a.unescape_value() {
                                    if v.as_ref() != "0" {
                                        out.insert(v.into_owned());
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                if num_pr_depth.is_some() && e.name().local_name().as_ref() == b"numId" {
                    for a in e.attributes().flatten() {
                        if a.key.local_name().as_ref() == b"val" {
                            if let Ok(v) = a.unescape_value() {
                                if v.as_ref() != "0" {
                                    out.insert(v.into_owned());
                                }
                            }
                        }
                    }
                }
            }
            Event::End(_) => {
                if num_pr_depth == Some(depth) {
                    num_pr_depth = None;
                }
                depth = depth.saturating_sub(1);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(out)
}
/// 校验 document.xml 中所有 `w:hyperlink w:anchor` 指向存在的书签。
fn validate_hyperlink_anchors(xml: &[u8], limits: &OfficeLimits) -> Result<(), AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut bookmarks: BTreeSet<String> = BTreeSet::new();
    let mut anchors: Vec<String> = Vec::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(|e| {
            AppError::docx_validation_failed(format!("document.xml XML 解析失败：{e}"))
        })?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                if depth > limits.max_xml_depth {
                    return Err(AppError::docx_validation_failed("XML 嵌套过深"));
                }
                let local = e.name().local_name();
                match local.as_ref() {
                    b"bookmarkStart" => {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"name" {
                                if let Ok(v) = a.unescape_value() {
                                    bookmarks.insert(v.into_owned());
                                }
                            }
                        }
                    }
                    b"hyperlink" => {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"anchor" {
                                if let Ok(v) = a.unescape_value() {
                                    anchors.push(v.into_owned());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                let local = e.name().local_name();
                match local.as_ref() {
                    b"bookmarkStart" => {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"name" {
                                if let Ok(v) = a.unescape_value() {
                                    bookmarks.insert(v.into_owned());
                                }
                            }
                        }
                    }
                    b"hyperlink" => {
                        for a in e.attributes().flatten() {
                            if a.key.local_name().as_ref() == b"anchor" {
                                if let Ok(v) = a.unescape_value() {
                                    anchors.push(v.into_owned());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::Eof => break,
            _ => {}
        }
    }
    for a in anchors {
        if !bookmarks.contains(&a) {
            return Err(fail_msg(format!("超链接锚点指向不存在的书签：{a}")));
        }
    }
    Ok(())
}