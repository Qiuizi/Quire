//! Quire M2 contract types — 1:1 mirror of docs/m2/quire-m2-backend-plan.md §6 (camelCase JSON).
//! This module is type-only; every Tauri `invoke` for M2 lives in services/ipcM2.ts.

export type M2ErrorCode =
  | "CONFLICT"
  | "SAVE_FAILED"
  | "READ_ONLY"
  | "DISK_FULL"
  | "TARGET_EXISTS"
  | "NOT_FOUND"
  | "DB_ERROR"
  | "INDEX_NOT_READY"
  | "XLSX_VALIDATION_FAILED"
  | "XLSX_FEATURE_RISK";

export interface DocumentIdentity {
  docKey: string;
  kind: string;
  canonicalPath: string;
  fingerprint: string;
  readOnly: boolean;
  relocatedFrom: string | null;
}

export type AnchorState = "ok" | "reanchored" | "orphaned";
export type BackendAnnotationKind = "highlight" | "underline" | "note" | "strikeout";
/** M2 palette only; legacy blue/rose may still be returned from old DB rows. */
export type M2HighlightColor = "amber" | "mist" | "sage" | "lotus";

export interface PdfAnchor {
  kind: "pdf";
  /** 1-based page number. */
  page: number;
  /** [x, y, w, h] in 0..1 relative to the displayed page box. */
  rects: Array<[number, number, number, number]>;
  textStart?: number;
  textEnd?: number;
  rotation?: number;
}

export interface TextAnchor {
  kind: "text";
  lineStart: number;
  colStart: number;
  lineEnd: number;
  colEnd: number;
  charStart?: number;
  charEnd?: number;
  basis: "source";
}

export interface DocxAnchor {
  kind: "docx";
  part: string;
  paragraphIndex: number;
  charStart?: number;
  charEnd?: number;
}

export interface PptxAnchor {
  kind: "pptx";
  slideIndex: number;
  shapeId?: string;
  paragraphIndex?: number;
  charStart?: number;
  charEnd?: number;
}

export interface XlsxAnchor {
  kind: "xlsx";
  sheetName: string;
  sheetIndex: number;
  range: string;
}

export interface EpubAnchor {
  kind: "epub";
  spineIndex: number;
  href: string;
  charStart?: number;
  charEnd?: number;
  elementPath?: string;
}
export interface CsvAnchor {
  kind: "csv";
  row: number;
  col: number;
  rowEnd?: number | null;
  colEnd?: number | null;
}
export type M2Anchor = PdfAnchor | TextAnchor | DocxAnchor | PptxAnchor | XlsxAnchor | EpubAnchor | CsvAnchor;

export interface BackendAnnotation {
  id: string;
  kind: BackendAnnotationKind;
  color: string;
  quote: string;
  quotePrefix?: string | null;
  quoteSuffix?: string | null;
  note?: string | null;
  /** 1-based page number for paginated formats, null for flow docs. */
  page?: number | null;
  anchor: M2Anchor | null;
  anchorState: AnchorState;
  orphaned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BackendAnnotationInput {
  id?: string;
  kind: BackendAnnotationKind;
  color: string;
  quote: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  note?: string;
  anchor: M2Anchor | null;
}

export interface AnnotationDeleteResult {
  id: string;
  deleted: boolean;
}

export interface AnnotationExportResult {
  targetPath: string;
  annotationCount: number;
  bytes: number;
}

export interface OutlineItemM2 {
  level: number;
  title: string;
  locator: M2Anchor | null;
  children: OutlineItemM2[];
}

export interface SlideItemM2 {
  index: number;
  title: string;
  notesPreview: string | null;
}

export interface SheetFrozenM2 {
  rows: number;
  columns: number;
}

export interface SheetInfoM2 {
  index: number;
  name: string;
  rowCount: number;
  columnCount: number;
  frozen: SheetFrozenM2;
  hidden: boolean;
}

export interface DocumentOutlineM2 {
  kind: string;
  items: OutlineItemM2[];
  slides: SlideItemM2[] | null;
  sheets: SheetInfoM2[] | null;
  truncated: boolean;
}

export interface DocumentHitM2 {
  docKey: string;
  path: string;
  title: string;
  kind: string;
  lastOpenedAt: string | null;
  missing: boolean;
}

export interface FulltextHitM2 {
  docKey: string;
  path: string;
  title: string;
  kind: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
  locator: M2Anchor | null;
  locationLabel: string;
}

export type SearchScope = "all" | "documents" | "fulltext";

export interface LibrarySearchResultM2 {
  requestId: string;
  documents: DocumentHitM2[];
  fulltext: FulltextHitM2[];
  indexState: "ready" | "building" | "empty" | string;
  truncated: boolean;
  cancelled: boolean;
}

export interface IndexStatusM2 {
  state: string;
  indexedDocs: number;
  pendingDocs: number;
  failedDocs: number;
  skippedDocs: number;
}

export interface DocumentSearchHitM2 {
  locator: M2Anchor | null;
  pageOnly: boolean;
  snippet: string;
  matchStart: number;
  matchLength: number;
  ratio: number;
}

export interface DocumentSearchResultM2 {
  hits: DocumentSearchHitM2[];
  truncated: boolean;
  pageOnlyPages: number[];
}

/** Best-effort extraction of the Rust AppError `{ code, message }` returned via invoke rejection. */
export function m2ErrorCode(e: unknown): string | null {
  if (e && typeof e === "object" && "code" in e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  if (typeof e === "string") {
    const m = e.match(/（([A-Z_]+)）/);
    if (m) return m[1];
    if (/^[A-Z_]+$/.test(e.trim())) return e.trim();
  }
  return null;
}
/* ------------------------------ T4: editing ------------------------------ */
export interface TextForEditM2 {
  docKey: string;
  text: string;
  encoding: string;
  bom: boolean;
  newline: string;
  mixedNewlines: boolean;
  fingerprint: string;
  readOnly: boolean;
  hadReplacementChars: boolean;
  readOnlyReason?: string | null;
}
export interface SaveResultM2 {
  fingerprint: string;
  savedAt: string;
  backupPath?: string;
  draftCleared: boolean;
}
export interface SaveAsResultM2 {
  targetPath: string;
  fingerprint: string;
  docKey: string;
}
export interface DraftM2 {
  docKey: string;
  content: string;
  baseFingerprint: string;
  encoding: string;
  bom: boolean;
  newline: string;
  updatedAt: string;
  stale: boolean;
}
export interface EditSettingsM2 {
  autoSaveOriginal: boolean;
  draftEnabled: boolean;
}
export interface FileChangedEventM2 {
  docId: number;
  docKey: string;
  path: string;
  fingerprint: string;
  selfWrite: boolean;
}

/* --------------------------- T5: PDF page operations --------------------------- */
export type PdfPageOpM2 =
  | { type: "reorder"; order: number[] }
  | { type: "rotate"; pages: number[]; delta: number }
  | { type: "delete"; pages: number[] }
  | { type: "insert"; at: number; sourcePath: string; sourcePages?: number[] | null };

export interface PdfPermissionsM2 {
  encrypted: boolean;
  signed: boolean;
  pageOpsAllowed: boolean;
  overwriteAllowed: boolean;
  reason: string | null;
}

export interface PdfOpsResultM2 {
  targetPath: string;
  pageCount: number;
  fingerprint: string;
  backupPath: string | null;
  warnings: string[];
}

/* ------------------------- T6: XLSX lightweight cell editing ------------------------- */
export interface SheetInfoM2 {
  name: string;
  rowCount: number;
  columnCount: number;
  hidden: boolean;
}

export interface XlsxCellStyleM2 {
  bold: boolean;
  italic: boolean;
  numberFormat: string;
  fillColor: string | null;
  fontColor: string | null;
  horizontalAlign: string | null;
}

export interface XlsxCellM2 {
  address: string;
  valueType: "empty" | "string" | "number" | "bool" | "error" | "date";
  value: unknown;
  display: string;
  formula: string | null;
  style: XlsxCellStyleM2 | null;
  recalcState?: "cached" | "recalculated" | "unsupported";
  unsupported?: boolean;
}

export interface XlsxWindowM2 {
  sheetIndex: number;
  rowStart: number;
  colStart: number;
  cells: XlsxCellM2[][];
}

export interface XlsxEditSessionM2 {
  sessionId: string;
  fingerprint: string;
  sheets: SheetInfoM2[];
  warnings: string[];
  overwriteRecommended: boolean;
  editable: boolean;
  readOnlyReason: string | null;
  formulaCount?: number;
  recalcStatus?: XlsxRecalcStatus;
  fullCalcOnLoad?: boolean;
}

export type XlsxPatchM2 =
  | { kind: "string"; sheetIndex: number; address: string; value: string }
  | { kind: "number"; sheetIndex: number; address: string; value: number }
  | { kind: "bool"; sheetIndex: number; address: string; value: boolean }
  | { kind: "formula"; sheetIndex: number; address: string; value: string }
  | { kind: "clear"; sheetIndex: number; address: string };

export type XlsxRecalcStatus = "notNeeded" | "idle" | "running" | "done" | "cancelled" | "timeout" | "skippedLimit" | "stale";
export interface XlsxRecalcSummary { status: XlsxRecalcStatus; sessionRevision: number; formulaCount: number; changedCount: number; errorCount: number; circularCount: number; unsupportedCount: number; unsupportedFunctions: string[]; durationMs: number; }
export interface XlsxRecalcCell { sheetIndex: number; address: string; valueType: "number" | "string" | "bool" | "error" | "blank"; value: number | string | boolean | null; display: string; error: string | null; circular: boolean; unsupported: boolean; unsupportedFunction: string | null; }
export interface XlsxFormulaIssue { sheetIndex: number; sheetName: string; address: string; kind: "error" | "circular" | "unsupported"; error: string | null; functionName: string | null; }
export interface XlsxRecalcResult extends XlsxRecalcSummary { requestId: string | null; changedCells: XlsxRecalcCell[]; truncated: boolean; }
export interface XlsxFunctionInfo { name: string; category: string; signature: string; supported: boolean; }
export interface XlsxPatchResultM2 {
  applied: number;
  changed: XlsxCellM2[];
  recalc?: XlsxRecalcSummary | null;
}

export interface XlsxSaveResultM2 {
  targetPath: string;
  fingerprint: string;
  backupPath: string | null;
  validated: boolean;
  warnings: string[];
}

export interface DraftResidueReport {
  migrated: number;
  removed: number;
  skipped: number;
  items: { sourcePath: string; action: "migrated" | "removed" | "skipped" }[];
}


