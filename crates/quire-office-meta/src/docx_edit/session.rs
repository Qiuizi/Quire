//! DOCX 编辑会话仓库、草稿与保存安全门。

use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use quire_core::AppError;
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

use super::package::{
    build_package_with, validate_package, AllowedChanges, PackageParts, PART_CONTENT_TYPES,
    PART_NUMBERING, PART_RELS,
};
use super::parse::{
    parse_document_full, parse_styles, settings_track_revisions, StyleSet,
};
use super::patch::{apply_patch_to_state, DocxState};
use super::{DocxBlock, DocxPatch, DocxPatchResult};
use crate::limits::OfficeLimits;
use crate::zip_util::{open_zip, read_entry};

const MAX_SESSIONS: usize = 4;
const BACKUP_KEEP: usize = 5;
static SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxSessionInfo {
    pub session_id: String,
    pub doc_key: String,
    pub fingerprint: String,
    pub block_count: u32,
    pub warnings: Vec<String>,
    pub overwrite_allowed: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBlocksPage {
    pub start: u32,
    pub blocks: Vec<DocxBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxSaveResult {
    pub target_path: String,
    pub fingerprint: String,
    pub backup_path: Option<String>,
    pub validated: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDraft {
    pub doc_key: String,
    pub base_fingerprint: String,
    pub patches: Vec<DocxPatch>,
    pub updated_at: String,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDraft {
    doc_key: String,
    base_fingerprint: String,
    patches: Vec<DocxPatch>,
    updated_at: String,
    source_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDraftPutResult {
    pub updated_at: String,
}

#[derive(Clone)]
struct DocxEditSession {
    session_id: String,
    doc_key: String,
    source_path: PathBuf,
    fingerprint: String,
    source_bytes: Vec<u8>,
    xml: Vec<u8>,
    rels: Option<Vec<u8>>,
    numbering: Option<Vec<u8>>,
    content_types: Option<Vec<u8>>,
    original_rels: Option<Vec<u8>>,
    original_numbering: Option<Vec<u8>>,
    original_content_types: Option<Vec<u8>>,
    original_blocks: Vec<DocxBlock>,
    blocks: Vec<DocxBlock>,
    bookmarks: Vec<super::DocxBookmark>,
    styles: StyleSet,
    patches: Vec<DocxPatch>,
    warnings: Vec<String>,
    feature_risks: Vec<String>,
    overwrite_allowed: bool,
    editable: bool,
    read_only_reason: Option<String>,
    track_revisions: bool,
}

#[derive(Default)]
pub struct DocxEditStore {
    sessions: Mutex<HashMap<String, DocxEditSession>>,
}

fn fingerprint_hex(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

fn now_iso_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Howard Hinnant civil_from_days
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

fn is_disk_full(err: &std::io::Error) -> bool {
    matches!(err.kind(), std::io::ErrorKind::StorageFull)
        || matches!(err.raw_os_error(), Some(112) | Some(39) | Some(28))
}

fn map_io_err(e: std::io::Error, what: &str) -> AppError {
    if is_disk_full(&e) {
        AppError::disk_full(format!("{what}失败：磁盘空间不足"))
    } else {
        AppError::save_failed(format!("{what}失败：{e}"))
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    if let (Ok(ca), Ok(cb)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        return ca == cb;
    }
    let na = a.to_string_lossy().replace('\\', "/").to_lowercase();
    let nb = b.to_string_lossy().replace('\\', "/").to_lowercase();
    na == nb
}

fn draft_path(app_data_dir: &Path, doc_key: &str) -> PathBuf {
    app_data_dir
        .join("drafts")
        .join(format!("{doc_key}.docx-draft.json"))
}

fn validate_doc_key(doc_key: &str) -> Result<(), AppError> {
    if doc_key.len() == 32
        && doc_key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(())
    } else {
        Err(AppError::invalid_argument_reason(
            "docKey 必须是 32 位小写十六进制",
            "invalidDocKey",
        ))
    }
}

fn draft_path_checked(app_data_dir: &Path, doc_key: &str) -> Result<PathBuf, AppError> {
    validate_doc_key(doc_key)?;
    let dir = app_data_dir.join("drafts");
    let p = dir.join(format!("{doc_key}.docx-draft.json"));
    if p.parent() != Some(dir.as_path()) {
        return Err(AppError::invalid_argument_reason(
            "docKey 必须是 32 位小写十六进制",
            "invalidDocKey",
        ));
    }
    Ok(p)
}

fn backup_dir(app_data_dir: &Path, doc_key: &str) -> PathBuf {
    app_data_dir.join("backups").join(doc_key)
}

fn list_backups(dir: &Path) -> Vec<PathBuf> {
    let mut items: Vec<(String, PathBuf)> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.file_name().to_string_lossy().ends_with(".bak"))
                .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
                .collect()
        })
        .unwrap_or_default();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.into_iter().map(|(_, p)| p).collect()
}

fn backup_current(app_data_dir: &Path, doc_key: &str, bytes: &[u8]) -> Result<PathBuf, AppError> {
    let dir = backup_dir(app_data_dir, doc_key);
    std::fs::create_dir_all(&dir).map_err(|e| map_io_err(e, "创建备份目录"))?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut name = String::new();
    for attempt in 0..100u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let candidate = format!(
            "{millis:013}-{:x}{:x}{attempt:x}.bak",
            std::process::id(),
            nanos & 0xffff_ffff
        );
        if !dir.join(&candidate).exists() {
            name = candidate;
            break;
        }
    }
    if name.is_empty() {
        return Err(AppError::save_failed("无法生成备份文件名"));
    }
    let target = dir.join(name);
    let mut tmp = NamedTempFile::new_in(&dir).map_err(|e| map_io_err(e, "创建备份临时文件"))?;
    tmp.write_all(bytes)
        .map_err(|e| map_io_err(e, "写入备份文件"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| map_io_err(e, "同步备份文件"))?;
    tmp.persist(&target)
        .map_err(|e| map_io_err(e.error, "保存备份文件"))?;
    for old in list_backups(&dir).into_iter().skip(BACKUP_KEEP) {
        let _ = std::fs::remove_file(old);
    }
    Ok(target)
}

impl DocxEditStore {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, DocxEditSession>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn require<'a>(
        map: &'a mut HashMap<String, DocxEditSession>,
        session_id: &str,
    ) -> Result<&'a mut DocxEditSession, AppError> {
        map.get_mut(session_id)
            .ok_or_else(|| AppError::not_found(format!("DOCX 编辑会话不存在：{session_id}")))
    }

    pub fn open(
        &self,
        doc_key: &str,
        source_path: &Path,
        bytes: &[u8],
        is_docm_ext: bool,
        limits: &OfficeLimits,
    ) -> Result<DocxSessionInfo, AppError> {
        let mut archive = open_zip(bytes, limits)?;
        let mut total_read = 0u64;
        let doc_xml = read_entry(&mut archive, "word/document.xml", limits, &mut total_read)?
            .ok_or_else(|| AppError::parse_failed("DOCX 缺少 word/document.xml"))?;
        let styles_xml = read_entry(&mut archive, "word/styles.xml", limits, &mut total_read)?;
        let settings_xml = read_entry(&mut archive, "word/settings.xml", limits, &mut total_read)?;
        let rels_xml = read_entry(&mut archive, "word/_rels/document.xml.rels", limits, &mut total_read)?;
        let numbering_xml = read_entry(&mut archive, "word/numbering.xml", limits, &mut total_read)?;
        let content_types_xml = read_entry(&mut archive, "[Content_Types].xml", limits, &mut total_read)?;
        let names: Vec<String> = (0..archive.len())
            .filter_map(|i| archive.by_index_raw(i).ok().map(|e| e.name().to_string()))
            .collect();
        let mut feature_risks: Vec<String> = Vec::new();
        if is_docm_ext {
            feature_risks.push("docm".into());
        }
        let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
        if lower.iter().any(|n| n == "word/vbaproject.bin") {
            feature_risks.push("macro".into());
        }
        if lower
            .iter()
            .any(|n| n.starts_with("_xmlsignatures/") || n.starts_with("word/_xmlsignatures/"))
        {
            feature_risks.push("digitalSignature".into());
        }
        let track_revisions = settings_xml
            .as_deref()
            .map(|x| settings_track_revisions(x, limits))
            .unwrap_or(false);
        let styles = match styles_xml.as_deref() {
            Some(x) => parse_styles(x, limits)?,
            None => StyleSet::default(),
        };
        let parsed = parse_document_full(
            &doc_xml,
            &styles,
            numbering_xml.as_deref(),
            rels_xml.as_deref(),
            limits,
            track_revisions,
        )?;
        let mut warnings = feature_risks.clone();
        if track_revisions {
            warnings.push("trackRevisions".into());
        }
        if parsed.has_alt_chunk {
            warnings.push("altChunk".into());
        }
        if !track_revisions && parsed.blocks.iter().any(|b| !b.editable) {
            warnings.push("readOnlyParagraphs".into());
        }
        let editable = !track_revisions;
        let read_only_reason = if track_revisions {
            Some("trackRevisions".into())
        } else {
            None
        };
        let seq = SESSION_SEQ.fetch_add(1, Ordering::SeqCst);
        let session_id = format!(
            "docx-{}-{}-{seq}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let overwrite_allowed = feature_risks.is_empty();
        let session = DocxEditSession {
            session_id: session_id.clone(),
            doc_key: doc_key.to_string(),
            source_path: source_path.to_path_buf(),
            fingerprint: fingerprint_hex(bytes),
            source_bytes: bytes.to_vec(),
            xml: doc_xml,
            original_rels: rels_xml.clone(),
            rels: rels_xml,
            original_numbering: numbering_xml.clone(),
            numbering: numbering_xml,
            original_content_types: content_types_xml.clone(),
            content_types: content_types_xml,
            original_blocks: parsed.blocks.clone(),
            blocks: parsed.blocks,
            bookmarks: parsed.bookmarks,
            styles,
            patches: Vec::new(),
            warnings: warnings.clone(),
            overwrite_allowed,
            feature_risks,
            editable,
            read_only_reason: read_only_reason.clone(),
            track_revisions,
        };
        let mut session = session;
        let info = DocxSessionInfo {
            session_id,
            doc_key: doc_key.to_string(),
            fingerprint: session.fingerprint.clone(),
            block_count: session.blocks.len() as u32,
            warnings,
            overwrite_allowed,
            editable,
            read_only_reason,
        };
        let mut map = self.lock();
        if map.len() >= MAX_SESSIONS {
            return Err(AppError::budget_exceeded(
                (map.len() + 1) as u64,
                MAX_SESSIONS as u64,
            ));
        }
        map.insert(info.session_id.clone(), session);
        Ok(info)
    }

    pub fn page_setup(
        &self,
        session_id: &str,
    ) -> Result<Vec<super::DocxSectionSetup>, AppError> {
        let map = self.lock();
        let s = map
            .get(session_id)
            .ok_or_else(|| AppError::not_found(format!("DOCX 编辑会话不存在：{session_id}")))?;
        Ok(super::sections::page_setup(&s.xml, &OfficeLimits::default()))
    }
    pub fn list_bookmarks(&self, session_id: &str) -> Result<Vec<super::DocxBookmark>, AppError> {
        let map = self.lock();
        let s = map
            .get(session_id)
            .ok_or_else(|| AppError::not_found(format!("DOCX 编辑会话不存在：{session_id}")))?;
        Ok(s.bookmarks
            .iter()
            .filter(|b| !b.name.starts_with("_GoBack") && !b.name.starts_with("_Toc"))
            .cloned()
            .collect())
    }
    pub fn read_blocks(
        &self,
        session_id: &str,
        start: u32,
        count: u32,
    ) -> Result<DocxBlocksPage, AppError> {
        let map = self.lock();
        let s = map
            .get(session_id)
            .ok_or_else(|| AppError::not_found(format!("DOCX 编辑会话不存在：{session_id}")))?;
        let start_usize = start as usize;
        let end = start_usize
            .saturating_add(count as usize)
            .min(s.blocks.len());
        let blocks = if start_usize >= s.blocks.len() {
            Vec::new()
        } else {
            s.blocks[start_usize..end].to_vec()
        };
        Ok(DocxBlocksPage { start, blocks })
    }

    pub fn apply_patches(
        &self,
        session_id: &str,
        patches: &[DocxPatch],
        limits: &OfficeLimits,
    ) -> Result<DocxPatchResult, AppError> {
        let mut map = self.lock();
        let session = Self::require(&mut map, session_id)?;
        let mut trial = session.clone();
        let mut changed_indices: BTreeSet<u32> = BTreeSet::new();
        let mut result_warnings: Vec<String> = Vec::new();
        let mut state = DocxState {
            xml: trial.xml.clone(),
            rels: trial.rels.clone(),
            numbering: trial.numbering.clone(),
            content_types: trial.content_types.clone(),
        };
        for patch in patches {
            let (new_state, changed, warns) = apply_patch_to_state(
                &state,
                &trial.styles,
                limits,
                trial.track_revisions,
                patch,
            )?;
            state = new_state;
            trial.patches.push(patch.clone());
            for idx in changed {
                changed_indices.insert(idx);
            }
            for w in warns {
                if !result_warnings.contains(&w) {
                    result_warnings.push(w.clone());
                }
                if !trial.warnings.contains(&w) {
                    trial.warnings.push(w);
                }
            }
        }
        if !patches.is_empty() {
            trial.xml = state.xml;
            trial.rels = state.rels;
            trial.numbering = state.numbering;
            trial.content_types = state.content_types;
            let parsed = parse_document_full(
                &trial.xml,
                &trial.styles,
                trial.numbering.as_deref(),
                trial.rels.as_deref(),
                limits,
                trial.track_revisions,
            )?;
            trial.blocks = parsed.blocks;
            trial.bookmarks = parsed.bookmarks;
        }
        let changed: Vec<DocxBlock> = trial
            .blocks
            .iter()
            .filter(|b| changed_indices.contains(&b.paragraph_index))
            .cloned()
            .collect();
        let result = DocxPatchResult {
            applied: patches.len() as u32,
            changed,
            warnings: result_warnings,
        };
        *session = trial;
        Ok(result)
    }

    fn write_validated_temp(
        session: &DocxEditSession,
        dir: &Path,
        limits: &OfficeLimits,
    ) -> Result<(NamedTempFile, Vec<u8>), AppError> {
        let mut allowed = AllowedChanges::document_only();
        let mut replacements: Vec<(&str, Vec<u8>)> = Vec::new();
        let mut additions: Vec<(&str, Vec<u8>)> = Vec::new();
        if session.rels != session.original_rels {
            if let Some(rel) = &session.rels {
                if session.original_rels.is_some() {
                    allowed.allow(PART_RELS);
                    replacements.push((PART_RELS, rel.clone()));
                } else {
                    allowed.allow_new(PART_RELS);
                    additions.push((PART_RELS, rel.clone()));
                }
            }
        }
        if session.numbering != session.original_numbering {
            if let Some(num) = &session.numbering {
                if session.original_numbering.is_some() {
                    allowed.allow(PART_NUMBERING);
                    replacements.push((PART_NUMBERING, num.clone()));
                } else {
                    allowed.allow_new(PART_NUMBERING);
                    additions.push((PART_NUMBERING, num.clone()));
                }
            }
        }
        if session.content_types != session.original_content_types {
            if let Some(ct) = &session.content_types {
                if session.original_content_types.is_some() {
                    allowed.allow(PART_CONTENT_TYPES);
                    replacements.push((PART_CONTENT_TYPES, ct.clone()));
                } else {
                    allowed.allow_new(PART_CONTENT_TYPES);
                    additions.push((PART_CONTENT_TYPES, ct.clone()));
                }
            }
        }
        let pkg_parts = PackageParts {
            document_xml: &session.xml,
            replacements,
            additions,
        };
        let out = build_package_with(&session.source_bytes, &pkg_parts, limits)?;
        let mut tmp = NamedTempFile::new_in(dir).map_err(|e| map_io_err(e, "创建临时文件"))?;
        {
            let f = tmp.as_file_mut();
            f.write_all(&out).map_err(|e| map_io_err(e, "写入临时文件"))?;
            f.flush().map_err(|e| map_io_err(e, "刷新临时文件"))?;
            f.sync_all().map_err(|e| map_io_err(e, "同步临时文件"))?;
        }
        let bytes = std::fs::read(tmp.path())
            .map_err(|e| AppError::save_failed(format!("回读临时文件失败：{e}")))?;
        let changed: BTreeSet<u32> = session
            .patches
            .iter()
            .flat_map(|p| p.paragraph_indexes())
            .collect();
        validate_package(
            &session.source_bytes,
            &bytes,
            &session.xml,
            &session.blocks,
            &session.original_blocks,
            &changed,
            &session.styles,
            limits,
            &allowed,
        )?;
        Ok((tmp, bytes))
    }

    pub fn save_as(
        &self,
        session_id: &str,
        target_path: &Path,
        overwrite_existing: bool,
        app_data_dir: &Path,
        limits: &OfficeLimits,
    ) -> Result<DocxSaveResult, AppError> {
        let mut map = self.lock();
        let session = Self::require(&mut map, session_id)?;
        if target_path.as_os_str().is_empty() {
            return Err(AppError::invalid_argument("目标路径为空"));
        }
        if same_path(&session.source_path, target_path) {
            return Err(AppError::invalid_argument(
                "另存为目标不能是原文件，覆盖原件请使用覆盖确认",
            ));
        }
        let parent = target_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        if !parent.exists() {
            return Err(AppError::not_found(format!(
                "目标目录不存在：{}",
                parent.display()
            )));
        }
        if target_path.exists() && !overwrite_existing {
            return Err(AppError::target_exists(target_path.display().to_string()));
        }
        let (tmp, bytes) = Self::write_validated_temp(session, parent, limits)?;
        let fp = fingerprint_hex(&bytes);
        tmp.persist(target_path)
            .map_err(|e| map_io_err(e.error, "保存目标文件"))?;
        let _ = std::fs::remove_file(draft_path(app_data_dir, &session.doc_key));
        Ok(DocxSaveResult {
            target_path: target_path.display().to_string(),
            fingerprint: fp,
            backup_path: None,
            validated: true,
            warnings: session.warnings.clone(),
        })
    }

    pub fn overwrite(
        &self,
        session_id: &str,
        expected_fingerprint: &str,
        acknowledge_warnings: bool,
        app_data_dir: &Path,
        limits: &OfficeLimits,
    ) -> Result<DocxSaveResult, AppError> {
        let mut map = self.lock();
        let session = Self::require(&mut map, session_id)?;
        if !session.overwrite_allowed {
            return Err(AppError::docx_feature_risk(
                "该 DOCX 为 .docm、含宏或数字签名，禁止覆盖原件，请另存为新文件",
                session.feature_risks.clone(),
            ));
        }
        if !session.warnings.is_empty() && !acknowledge_warnings {
            return Err(AppError::docx_feature_risk(
                format!(
                    "覆盖前请确认文档告警：{}",
                    session.warnings.join(", ")
                ),
                session.warnings.clone(),
            ));
        }
        match std::fs::metadata(&session.source_path) {
            Ok(meta) if meta.permissions().readonly() => {
                return Err(AppError::read_only("文件为只读，无法覆盖原件"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return Err(AppError::read_only("没有写入权限，无法覆盖原件"));
            }
            _ => {}
        }
        let disk = std::fs::read(&session.source_path)
            .map_err(|e| AppError::save_failed(format!("无法读取原文件：{e}")))?;
        let disk_fp = fingerprint_hex(&disk);
        if disk_fp != expected_fingerprint || disk_fp != session.fingerprint {
            return Err(AppError::conflict(disk_fp));
        }
        let parent = session
            .source_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let (tmp, bytes) = Self::write_validated_temp(session, parent, limits)?;
        let new_fp = fingerprint_hex(&bytes);
        let backup = backup_current(app_data_dir, &session.doc_key, &disk)?;
        tmp.persist(&session.source_path)
            .map_err(|e| map_io_err(e.error, "替换原文件"))?;
        session.source_bytes = bytes;
        session.original_rels = session.rels.clone();
        session.original_numbering = session.numbering.clone();
        session.original_content_types = session.content_types.clone();
        session.fingerprint = new_fp.clone();
        session.original_blocks = session.blocks.clone();
        session.patches.clear();
        let _ = std::fs::remove_file(draft_path(app_data_dir, &session.doc_key));
        Ok(DocxSaveResult {
            target_path: session.source_path.display().to_string(),
            fingerprint: new_fp,
            backup_path: Some(backup.display().to_string()),
            validated: true,
            warnings: session.warnings.clone(),
        })
    }

    pub fn session_source(&self, session_id: &str) -> Option<(PathBuf, String)> {
        let map = self.lock();
        map.get(session_id)
            .map(|s| (s.source_path.clone(), s.doc_key.clone()))
    }

    pub fn close(&self, session_id: &str) -> Result<(), AppError> {
        let mut map = self.lock();
        if map.remove(session_id).is_none() {
            return Err(AppError::not_found(format!(
                "DOCX 编辑会话不存在：{session_id}"
            )));
        }
        Ok(())
    }

    pub fn draft_put(
        &self,
        session_id: &str,
        app_data_dir: &Path,
    ) -> Result<DocxDraftPutResult, AppError> {
        let map = self.lock();
        let session = map
            .get(session_id)
            .ok_or_else(|| AppError::not_found(format!("DOCX 编辑会话不存在：{session_id}")))?;
        let target = draft_path_checked(app_data_dir, &session.doc_key)?;
        let updated_at = now_iso_utc();
        let stored = StoredDraft {
            doc_key: session.doc_key.clone(),
            base_fingerprint: session.fingerprint.clone(),
            patches: session.patches.clone(),
            updated_at: updated_at.clone(),
            source_path: session.source_path.display().to_string(),
        };
        let dir = app_data_dir.join("drafts");
        std::fs::create_dir_all(&dir).map_err(|e| map_io_err(e, "创建草稿目录"))?;
        let json = serde_json::to_vec_pretty(&stored)
            .map_err(|e| AppError::db_error(format!("草稿序列化失败：{e}")))?;
        let mut tmp = NamedTempFile::new_in(&dir).map_err(|e| map_io_err(e, "创建草稿临时文件"))?;
        tmp.write_all(&json)
            .map_err(|e| map_io_err(e, "写入草稿"))?;
        tmp.as_file()
            .sync_all()
            .map_err(|e| map_io_err(e, "同步草稿"))?;
        tmp.persist(target)
            .map_err(|e| map_io_err(e.error, "保存草稿"))?;
        Ok(DocxDraftPutResult { updated_at })
    }

    pub fn draft_get(
        &self,
        doc_key: &str,
        app_data_dir: &Path,
    ) -> Result<Option<DocxDraft>, AppError> {
        let path = draft_path_checked(app_data_dir, doc_key)?;
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(&path).map_err(|e| map_io_err(e, "读取草稿"))?;
        // v0.4.0：读取失败的旧草稿（如旧版本不认识的新补丁类型）按无草稿处理。
        let Ok(stored) = serde_json::from_slice::<StoredDraft>(&bytes) else {
            return Ok(None);
        };
        let stale = match std::fs::read(&stored.source_path) {
            Ok(current) => fingerprint_hex(&current) != stored.base_fingerprint,
            Err(_) => true,
        };
        Ok(Some(DocxDraft {
            doc_key: stored.doc_key,
            base_fingerprint: stored.base_fingerprint,
            patches: stored.patches,
            updated_at: stored.updated_at,
            stale,
        }))
    }

    pub fn draft_delete(&self, doc_key: &str, app_data_dir: &Path) -> Result<(), AppError> {
        let path = draft_path_checked(app_data_dir, doc_key)?;
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(map_io_err(e, "删除草稿")),
        }
    }
}