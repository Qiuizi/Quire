//! Quire M3 contract DTOs — 1:1 mirror of docs/m3/quire-m3-backend-overview.md (camelCase JSON).
import type { M2Anchor, M2HighlightColor } from "./contractM2";

export type M3AnnotationKind = "highlight" | "underline" | "note" | "strikeout";
export type M3Anchor = M2Anchor | EpubAnchor;

export interface EpubSpineItem {
  spineIndex: number;
  href: string;
  url: string;
  title: string | null;
  linear: boolean;
}
export type EpubAnchor = {
  kind: "epub";
  spineIndex: number;
  href: string;
  charStart?: number;
  charEnd?: number;
  elementPath?: string;
};
export interface EpubOpenResult {
  docKey: string;
  title: string;
  authors: string[];
  language: string | null;
  epubVersion: "2" | "3";
  spine: EpubSpineItem[];
  warnings: string[];
}
export interface EpubChapter {
  spineIndex: number;
  href: string;
  text: string;
}
export interface PdfAnnotationSkip {
  id: string;
  reason: string;
}
export interface PdfAnnotationsInspect {
  encrypted: boolean;
  signed: boolean;
  permissionsAllowAnnots: boolean;
  exportAllowed: boolean;
  overwriteAllowed: boolean;
  quireAnnotationCount: number;
  thirdPartyAnnotationCount: number;
  exportableCount: number;
  skipped: PdfAnnotationSkip[];
  reason: string | null;
}
export interface PdfAnnotWriteResult {
  targetPath: string;
  fingerprint: string;
  backupPath: string | null;
  written: number;
  removedPrevious: number;
  preservedThirdParty: number;
  skipped: PdfAnnotationSkip[];
  verified: true;
  warnings: string[];
}
export interface TaskProgressEvent {
  requestId: string;
  phase: string;
  done: number;
  total: number;
}

/* ------------------------------ split / companion / lease ------------------------------ */
export interface PaneState {
  docKey: string | null;
  role: "document" | "companionNote";
  locator: M3Anchor | null;
}
export interface WorkspaceLayout {
  mode: "single" | "split";
  orientation: "horizontal" | "vertical";
  ratio: number;
  primary: PaneState | null;
  secondary: PaneState | null;
}
export interface CompanionNote {
  sourceDocKey: string;
  noteDocKey: string;
  notePath: string;
  noteMissing: boolean;
  updatedAt: string;
}
export interface EditLeaseChangedEvent {
  docKey: string;
  holderId: string | null;
  reason: "acquired" | "released" | "takenOver";
}
export interface LeaseResult {
  granted: boolean;
  leaseId: string | null;
  currentHolderId: string | null;
}

/* ------------------------------ DOCX / CSV / Code ------------------------------ */
export interface DocxRun {
  charStart: number;
  charEnd: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}
export interface DocxBlock {
  paragraphIndex: number;
  kind: "paragraph" | "heading" | "tableCell";
  headingLevel: number | null;
  styleId: string | null;
  text: string;
  textHash: string;
  table: { tableIndex: number; row: number; col: number } | null;
  editable: boolean;
  readOnlyReasons: string[];
  runs: DocxRun[];
  paragraphFormat?: DocxParagraphFormat | null;
  list?: DocxListInfo | null;
  hyperlinks?: DocxHyperlink[];
}
export interface DocxListInfo { numId: string; level: number; listKind: "bullet" | "numbered"; }
export type DocxLinkTarget = { kind: "external"; url: string } | { kind: "anchor"; bookmark: string };
export interface DocxHyperlink { charStart: number; charEnd: number; target: DocxLinkTarget; }
export interface DocxBookmark { name: string; paragraphIndex: number; }
export interface DocxSectionSetup { index: number; pageWidthCm: number; pageHeightCm: number; marginTopCm: number; marginBottomCm: number; marginLeftCm: number; marginRightCm: number; orientation: "portrait" | "landscape"; }
export interface DocxParagraphFormat { align?: string | null; lineSpacing?: number | null; spaceBeforePt?: number | null; spaceAfterPt?: number | null; firstLineIndentPt?: number | null; leftIndentPt?: number | null; rightIndentPt?: number | null; }
export type DocxPatch =
  | { type: "replaceText"; paragraphIndex: number; baseTextHash: string; text: string }
  | { type: "setRunStyle"; paragraphIndex: number; baseTextHash: string; charStart: number; charEnd: number; bold?: boolean; italic?: boolean; underline?: boolean }
  | { type: "setParagraphStyle"; paragraphIndex: number; baseTextHash: string; styleId: string }
  | { type: "setRunFormat"; paragraphIndex: number; baseTextHash: string; charStart: number; charEnd: number; strike?: boolean; fontFamily?: string; fontSizePt?: number; color?: string }
  | { type: "setParagraphFormat"; paragraphIndex: number; baseTextHash: string; align?: "left" | "center" | "right" | "both"; lineSpacing?: number; spaceBeforePt?: number; spaceAfterPt?: number; firstLineIndentPt?: number; leftIndentPt?: number; rightIndentPt?: number }
  | { type: "setList"; paragraphIndexes: number[]; baseTextHashes: string[]; listKind: "bullet" | "numbered" | "none"; numberingMode?: "continue" | "restart" }
  | { type: "changeListLevel"; paragraphIndexes: number[]; baseTextHashes: string[]; delta: -1 | 1 }
  | { type: "setHyperlink"; paragraphIndex: number; baseTextHash: string; charStart: number; charEnd: number; target: DocxLinkTarget; text?: string }
  | { type: "removeHyperlink"; paragraphIndex: number; baseTextHash: string; charStart: number; charEnd: number }
  | { type: "setSectionPageMargins"; applyTo: "section" | "document"; sectionIndex?: number; marginTopCm: number; marginBottomCm: number; marginLeftCm: number; marginRightCm: number };
export interface DocxEditSession {
  sessionId: string;
  docKey: string;
  fingerprint: string;
  blockCount: number;
  warnings: string[];
  overwriteAllowed: boolean;
  editable: boolean;
  readOnlyReason: string | null;
}
export interface DocxBlocksPage {
  start: number;
  blocks: DocxBlock[];
}
export interface DocxPatchResult {
  applied: number;
  changed: DocxBlock[];
  warnings: string[];
}
export interface DocxSaveResult {
  targetPath: string;
  fingerprint: string;
  backupPath: string | null;
  validated: true;
  warnings: string[];
}
export interface DocxDraft {
  docKey: string;
  baseFingerprint: string;
  patches: DocxPatch[];
  updatedAt: string;
  stale: boolean;
}

export type CsvPatch = { row: number; col: number; value: string } | { row: number; col: number; clear: true };
export interface CsvOpenOptions {
  delimiter?: string | null;
  encoding?: string | null;
  hasHeader?: boolean | null;
}
export interface CsvSession {
  sessionId: string;
  docKey: string;
  fingerprint: string;
  delimiter: string;
  delimiterDetected: boolean;
  encoding: string;
  bom: boolean;
  newline: string;
  rowCount: number;
  columnCount: number;
  hasHeader: boolean;
  editable: boolean;
  readOnlyReason: string | null;
  warnings: string[];
}
export interface CsvWindow {
  rowStart: number;
  rows: string[][];
}
export interface CsvPatchResult {
  applied: number;
  changed: { row: number; col: number; value: string }[];
}
export interface CsvSaveResult {
  targetPath: string;
  fingerprint: string;
  backupPath: string | null;
  validated: true;
  warnings: string[];
}
export type CodeReadOnlyReason = "largeFile" | "attribute" | "permission" | "replacementChars" | "fileReadOnly" | null;
export interface CodeDetectResult {
  language: string | null;
  languageName: string | null;
  sizeBytes: number;
  lineCount: number;
  largeFile: boolean;
  editable: boolean;
  readOnlyReason: CodeReadOnlyReason;
}

/* ------------------------------ library / desktop / print ------------------------------ */
export type LibraryTagColor = "amber" | "mist" | "sage" | "lotus" | "slate" | "mauve";
export interface LibraryTag {
  id: number;
  name: string;
  color: LibraryTagColor | null;
  sortOrder: number;
  docCount: number;
}
export interface LibraryItem {
  docKey: string;
  path: string;
  title: string;
  kind: string;
  starred: boolean;
  starredAt: string | null;
  tags: LibraryTag[];
  lastOpenedAt: string | null;
  missing: boolean;
}
export interface LibraryFilter {
  starred?: boolean;
  tagIds?: number[];
  tagMatch?: "any" | "all";
  kinds?: string[];
  query?: string;
}
export interface LibraryListResult {
  items: LibraryItem[];
  nextCursor: string | null;
}
export interface LibraryImportResult {
  imported: LibraryItem[];
  duplicates: string[];
  unsupported: string[];
  failed: { path: string; code: string }[];
}
export interface LibraryPreview {
  docKey: string;
  kind: string;
  coverUrl: string | null;
  title: string | null;
  authors: string[];
  lines: string[];
  rows: string[][];
  language: string | null;
}
export interface OpenFileRequest {
  requestId: string;
  path: string;
  source: "coldStart" | "secondInstance";
  receivedAt: string;
}
export interface PrintCapabilities {
  webviewPrint: boolean;
  nativePdfExport: boolean;
  platform: string;
}
export interface PrintExportPdfResult {
  targetPath: string;
  bytes: number;
  pageCount?: number;
  warnings?: string[];
}
export type PdfExportRange = { kind: "all" } | { kind: "current"; currentPage: number } | { kind: "pages"; pages: string };
export interface PdfExportOptions {
  range?: PdfExportRange;
  paperSize?: "a3" | "a4" | "a5" | "b5" | "letter" | "legal";
  customPaper?: { widthMm: number; heightMm: number } | null;
  orientation?: "portrait" | "landscape";
  margins?: { topMm: number; bottomMm: number; leftMm: number; rightMm: number } | "source";
  includeAnnotations?: boolean;
  fitPdfToPaper?: boolean;
  scale?: number;
  printBackground?: boolean;
  headerFooter?: { enabled: boolean; title?: string | null; showPageNumbers?: boolean } | null;
}
export interface PrintExportPrepareResult { exportId: string; pageCount: number | null; sourcePageSize: { widthMm: number; heightMm: number } | null; warnings: string[]; }
export interface PrintExportPreviewResult { previewPath: string; pageCount: number; bytes: number; }
export interface PrintThumbnail { page: number; path: string; }

export type M3ErrorCode =
  | "EDIT_LEASE_CONFLICT"
  | "PDF_SIGNED"
  | "PDF_ANNOTATION_VALIDATION_FAILED"
  | "DOCX_READ_ONLY_NODE"
  | "DOCX_VALIDATION_FAILED"
  | "DOCX_FEATURE_RISK"
  | "CSV_VALIDATION_FAILED"
  | "EPUB_RESOURCE_DENIED"
  | "TAG_EXISTS";

export const LIBRARY_TAG_COLORS: readonly LibraryTagColor[] = ["amber", "mist", "sage", "lotus", "slate", "mauve"];
export const TAG_COLOR_LABELS: Record<LibraryTagColor, string> = {
  amber: "琥珀", mist: "雾蓝", sage: "鼠尾草", lotus: "莲粉", slate: "岩灰", mauve: "藕紫",
};
export function isLibraryTagColor(value: unknown): value is LibraryTagColor {
  return typeof value === "string" && (LIBRARY_TAG_COLORS as readonly string[]).includes(value);
}
export function normalizeCitationColor(c: string): M2HighlightColor {
  return c === "amber" || c === "mist" || c === "sage" || c === "lotus" ? c : "amber";
}
export function errorDetails(e: unknown): Record<string, unknown> | null {
  if (e && typeof e === "object" && "details" in e) {
    const d = (e as { details?: unknown }).details;
    if (d && typeof d === "object") return d as Record<string, unknown>;
  }
  return null;
}
export function errorReason(e: unknown): string | null {
  const r = errorDetails(e)?.reason;
  return typeof r === "string" ? r : null;
}



