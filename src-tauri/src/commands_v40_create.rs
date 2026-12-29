//! v0.4.0 B8：新建文档（内置模板，不覆盖已有文件） + written_paths 登记集合。

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use quire_core::AppError;
use quire_office_meta::OfficeLimits;
use serde::{Deserialize, Serialize};

static WRITTEN_PATHS: OnceLock<Mutex<BTreeSet<PathBuf>>> = OnceLock::new();

fn written_set() -> &'static Mutex<BTreeSet<PathBuf>> {
    WRITTEN_PATHS.get_or_init(|| Mutex::new(BTreeSet::new()))
}

pub fn register_written_path(path: &Path) {
    let mut set = written_set().lock().unwrap_or_else(|e| e.into_inner());
    set.insert(path.to_path_buf());
    if let Ok(c) = std::fs::canonicalize(path) {
        set.insert(c);
    }
}

pub fn is_written_path(path: &Path) -> bool {
    let set = written_set().lock().unwrap_or_else(|e| e.into_inner());
    if set.contains(path) {
        return true;
    }
    if let Ok(c) = std::fs::canonicalize(path) {
        return set.contains(&c);
    }
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentCreateResult {
    pub path: String,
    pub kind: String,
    pub fingerprint: String,
}

fn md_reading_notes() -> Vec<u8> {
    "# 读书笔记\n\n- 书名：\n- 作者：\n\n## 摘录\n\n## 想法\n".as_bytes().to_vec()
}

fn md_meeting_notes() -> Vec<u8> {
    "# 会议纪要\n\n- 时间：\n- 参会人：\n\n## 议题\n\n## 结论\n\n## 待办\n".as_bytes().to_vec()
}

fn docx_styles() -> String {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
</w:styles>"#
        .to_string()
}

fn docx_paragraph(text: &str, style: Option<&str>) -> String {
    let ppr = match style {
        Some(s) => format!("<w:pPr><w:pStyle w:val=\"{s}\"/></w:pPr>"),
        None => String::new(),
    };
    if text.is_empty() {
        format!("<w:p>{ppr}</w:p>")
    } else {
        let escaped = text
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        format!("<w:p>{ppr}<w:r><w:t xml:space=\"preserve\">{escaped}</w:t></w:r></w:p>")
    }
}

fn build_docx(template: &str) -> Vec<u8> {
    let body_text: String = match template {
        "readingNotes" => format!(
            "{}{}{}",
            docx_paragraph("读书笔记", Some("Heading1")),
            docx_paragraph("摘录", Some("Heading2")),
            docx_paragraph("想法", Some("Heading2"))
        ),
        "meetingNotes" => format!(
            "{}{}{}{}",
            docx_paragraph("会议纪要", Some("Heading1")),
            docx_paragraph("议题", Some("Heading2")),
            docx_paragraph("结论", Some("Heading2")),
            docx_paragraph("待办", Some("Heading2"))
        ),
        _ => docx_paragraph("", None),
    };
    let sect = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>"#;
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>{body_text}{sect}</w:body></w:document>"#
    );
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
    let entries: Vec<(&str, Vec<u8>)> = vec![
        ("[Content_Types].xml", content_types.as_bytes().to_vec()),
        ("_rels/.rels", root_rels.as_bytes().to_vec()),
        ("word/document.xml", document.into_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes().to_vec()),
        ("word/styles.xml", docx_styles().into_bytes()),
    ];
    zip_entries(&entries)
}

fn build_xlsx() -> Vec<u8> {
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let workbook = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
    let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>"#;
    let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#;
    let entries: Vec<(&str, Vec<u8>)> = vec![
        ("[Content_Types].xml", content_types.as_bytes().to_vec()),
        ("_rels/.rels", root_rels.as_bytes().to_vec()),
        ("xl/workbook.xml", workbook.as_bytes().to_vec()),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_bytes().to_vec()),
        ("xl/styles.xml", styles.as_bytes().to_vec()),
        ("xl/worksheets/sheet1.xml", sheet1.as_bytes().to_vec()),
    ];
    zip_entries(&entries)
}

fn zip_entries(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

pub fn template_bytes(kind: &str, template: &str) -> Result<Vec<u8>, AppError> {
    match (kind, template) {
        ("markdown", "blank") | ("text", "blank") | ("csv", "blank") => Ok(Vec::new()),
        ("markdown", "readingNotes") => Ok(md_reading_notes()),
        ("markdown", "meetingNotes") => Ok(md_meeting_notes()),
        ("docx", "blank") | ("docx", "readingNotes") | ("docx", "meetingNotes") => {
            Ok(build_docx(template))
        }
        ("xlsx", "blank") => Ok(build_xlsx()),
        _ => Err(AppError::invalid_argument_reason(
            format!("不支持的模板：{kind}/{template}"),
            "unknownTemplate",
        )),
    }
}

fn ext_matches(kind: &str, path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match kind {
        "markdown" => ext == "md" || ext == "markdown",
        "text" => ext == "txt",
        "docx" => ext == "docx",
        "xlsx" => ext == "xlsx",
        "csv" => ext == "csv",
        _ => false,
    }
}

pub fn document_create_impl(
    kind: String,
    template_id: Option<String>,
    target_path: String,
) -> Result<DocumentCreateResult, AppError> {
    if target_path.trim().is_empty() {
        return Err(AppError::invalid_argument("目标路径为空"));
    }
    let path = PathBuf::from(&target_path);
    if !matches!(kind.as_str(), "markdown" | "text" | "docx" | "xlsx" | "csv") {
        return Err(AppError::invalid_argument(format!("不支持的文档类型：{kind}")));
    }
    if !ext_matches(&kind, &path) {
        return Err(AppError::invalid_argument_reason(
            format!("文件扩展名与类型 {kind} 不匹配：{target_path}"),
            "extensionMismatch",
        ));
    }
    let template = template_id.unwrap_or_else(|| "blank".to_string());
    let bytes = template_bytes(&kind, &template)?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    if !parent.exists() {
        return Err(AppError::not_found(format!("目标目录不存在：{}", parent.display())));
    }
    if path.exists() {
        return Err(AppError::target_exists(target_path.clone()));
    }
    // 写后解析回读校验（DOCX/XLSX）。
    if kind == "docx" {
        quire_office_meta::extract_docx(&bytes, &OfficeLimits::default())
            .map_err(|e| AppError::parse_failed(format!("新建 DOCX 回读失败：{e}")))?;
    } else if kind == "xlsx" {
        quire_office_meta::extract_xlsx(&bytes, &OfficeLimits::default())
            .map_err(|e| AppError::parse_failed(format!("新建 XLSX 回读失败：{e}")))?;
    }
    let seq = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(".quire-create-{}-{seq}.tmp", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(&bytes)?;
        f.flush()?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::io(format!("写入临时文件失败：{e}")));
    }
    if path.exists() {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::target_exists(target_path.clone()));
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        if path.exists() {
            return Err(AppError::target_exists(target_path.clone()));
        }
        return Err(AppError::io(format!("落盘失败：{e}")));
    }
    register_written_path(&path);
    Ok(DocumentCreateResult {
        path: target_path,
        kind,
        fingerprint: quire_store::fingerprint_hex(&bytes),
    })
}

#[tauri::command]
pub async fn document_create(
    kind: String,
    template_id: Option<String>,
    target_path: String,
) -> Result<DocumentCreateResult, AppError> {
    tokio::task::spawn_blocking(move || document_create_impl(kind, template_id, target_path))
        .await
        .map_err(|e| AppError::io(format!("新建文档任务异常：{e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b8_all_template_combinations_and_errors() {
        let dir = std::env::temp_dir().join(format!("quire-b8-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let combos = [
            ("markdown", "blank", "a.md"),
            ("markdown", "readingNotes", "b.md"),
            ("markdown", "meetingNotes", "c.markdown"),
            ("text", "blank", "d.txt"),
            ("docx", "blank", "e.docx"),
            ("docx", "readingNotes", "f.docx"),
            ("docx", "meetingNotes", "g.docx"),
            ("xlsx", "blank", "h.xlsx"),
            ("csv", "blank", "i.csv"),
        ];
        for (kind, tpl, name) in combos {
            let p = dir.join(name);
            let res = document_create_impl(kind.into(), Some(tpl.into()), p.display().to_string()).unwrap();
            assert_eq!(res.kind, kind);
            assert!(p.exists());
            assert!(is_written_path(&p));
            if kind == "docx" {
                let bytes = std::fs::read(&p).unwrap();
                let ex = quire_office_meta::extract_docx(&bytes, &OfficeLimits::default()).unwrap();
                let _ = ex;
            }
            if kind == "xlsx" {
                let bytes = std::fs::read(&p).unwrap();
                let ex = quire_office_meta::extract_xlsx(&bytes, &OfficeLimits::default()).unwrap();
                assert!(!ex.sheets.is_empty());
            }
            // 不覆盖已有文件。
            let err = document_create_impl(kind.into(), Some(tpl.into()), p.display().to_string()).unwrap_err();
            assert_eq!(format!("{:?}", err.code()), "TargetExists");
        }
        // 默认 blank。
        let p = dir.join("default.md");
        let res = document_create_impl("markdown".into(), None, p.display().to_string()).unwrap();
        assert_eq!(res.kind, "markdown");
        assert_eq!(std::fs::read(&p).unwrap().len(), 0);
        // 错误 reason。
        let err = document_create_impl("markdown".into(), Some("nope".into()), dir.join("x.md").display().to_string()).unwrap_err();
        assert!(format!("{err:?}").contains("unknownTemplate"));
        let err = document_create_impl("docx".into(), Some("readingNotes".into()), dir.join("x.md").display().to_string()).unwrap_err();
        assert!(format!("{err:?}").contains("extensionMismatch"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}