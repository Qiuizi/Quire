//! DOCX 包重写与写前安全门（zip 字节透传 / XML 校验 / 关系校验 / 回读校验）。

use std::collections::BTreeSet;
use std::io::{Cursor, Read, Write};

use quick_xml::events::Event;
use quire_core::AppError;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use super::parse::{parse_document, StyleSet};
use super::DocxBlock;
use crate::limits::OfficeLimits;
use crate::zip_util::{open_zip, xml_reader};

fn map_zip_err(e: impl std::fmt::Display) -> AppError {
    AppError::docx_validation_failed(format!("DOCX 包处理失败：{e}"))
}

/// 只重新生成 word/document.xml；其余条目按原始压缩字节与顺序 raw_copy_file 透传。
pub fn build_package(
    original_bytes: &[u8],
    new_document_xml: &[u8],
    limits: &OfficeLimits,
) -> Result<Vec<u8>, AppError> {
    let mut archive = open_zip(original_bytes, limits)?;
    let len = archive.len();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut found_doc = false;
    for i in 0..len {
        let file = archive.by_index_raw(i).map_err(map_zip_err)?;
        let name = file.name().to_string();
        if name == "word/document.xml" {
            found_doc = true;
            let opts = SimpleFileOptions::default().compression_method(file.compression());
            let opts = match file.last_modified() {
                Some(t) => opts.last_modified_time(t),
                None => opts,
            };
            writer
                .start_file("word/document.xml", opts)
                .map_err(map_zip_err)?;
            writer.write_all(new_document_xml).map_err(map_zip_err)?;
        } else {
            writer.raw_copy_file(file).map_err(map_zip_err)?;
        }
    }
    if !found_doc {
        return Err(AppError::parse_failed("DOCX 缺少 word/document.xml"));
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
) -> Result<(), AppError> {
        // 1) zip 完整性 + 未改条目压缩字节逐字节一致（含顺序）。
    let orig_raw = raw_entries(original_bytes, limits)?;
    let out_raw = raw_entries(output_bytes, limits)?;
    if orig_raw.len() != out_raw.len() {
        return Err(fail_msg("输出 zip 条目数与原包不一致"));
    }
    for ((on, ob), (nn, nb)) in orig_raw.iter().zip(out_raw.iter()) {
        if on != nn {
            return Err(fail_msg(format!("zip 条目顺序发生变化：{on} -> {nn}")));
        }
        if on != "word/document.xml" && ob != nb {
            return Err(fail_msg(format!("未改条目 {on} 的压缩字节未逐字节透传")));
        }
    }
    let out_entries = read_all_entries(output_bytes, limits)?;
    let mut doc_found = false;
    let mut has_ct = false;
    let mut has_rels = false;
    let mut rels_xml: Option<Vec<u8>> = None;
    for (name, data) in &out_entries {
        match name.as_str() {
            "[Content_Types].xml" => has_ct = true,
            "word/_rels/document.xml.rels" => {
                has_rels = true;
                rels_xml = Some(data.clone());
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
    // 2) XML 良构。
    validate_xml_well_formed(new_document_xml, limits)?;
    let rels_bytes = rels_xml.unwrap();
    validate_xml_well_formed(&rels_bytes, limits)?;
    // 3) 关系校验。
    validate_relationships(new_document_xml, &rels_bytes, limits)?;
    // 4) 回读：全部段落 == 会话预期；未改段落 == 原文。
    let parsed = parse_document(new_document_xml, styles, limits, false)?;
    if parsed.blocks.len() != expected_blocks.len() {
        return Err(fail_msg("回读段落数量与会话不一致"));
    }
    for (got, exp) in parsed.blocks.iter().zip(expected_blocks.iter()) {
        if got.paragraph_index != exp.paragraph_index
            || got.text != exp.text
            || got.style_id != exp.style_id
            || got.runs != exp.runs
            || got.paragraph_format != exp.paragraph_format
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