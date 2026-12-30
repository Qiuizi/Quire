//! Contract types aligned with Quire M1 Rust serde output. Keep names/casing verbatim.

export type EngineId = "hayro-lopdf" | "pdfium";
export type Rotation = "r0" | "r90" | "r180" | "r270";
export type BitmapFormat = "rgba" | "png";

export type DocumentKind =
  | "pdf"
  | "markdown"
  | "text"
  | "docx"
  | "pptx"
  | "xlsx"
  | "epub"
  | "csv"
  | "code"
  | "html"
  | "image"
  | "unknown";

export interface PageSize {
  widthPt: number;
  heightPt: number;
  rotation: number;
}

export interface PdfDocumentInfo {
  pageCount: number;
  pages: PageSize[];
  encrypted: boolean;
  pdfVersion: string;
  engine: EngineId;
}

/** Actual Rust serde: externally tagged with camelCase fields. */
export type DocumentMeta =
  | { pdf: PdfDocumentInfo }
  | { text: { encoding: string; lineCount: number } }
  | { basic: { name: string; sizeBytes: number } };

export interface OpenedDocument {
  docId: number;
  rev: number;
  kind: DocumentKind;
  sizeBytes: number;
  meta: DocumentMeta;
  engine?: EngineId;
  rawUrl: string;
}

export interface OutlineItem {
  title: string;
  page: number | null;
  children: OutlineItem[];
}

export interface Outline {
  items: OutlineItem[];
  warnings: string[];
}

export interface Quad {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TextDir = string;
export type TextSource = string;

/** Rust enum serialization is PascalCase; normalized inside this module only. */
export type TextDirNorm = "horizontal" | "vertical";
export type TextSourceNorm = "hayro" | "lopdf";

export function normalizeTextDir(raw: string): TextDirNorm {
  return /vert/i.test(raw) ? "vertical" : "horizontal";
}

export function normalizeTextSource(raw: string): TextSourceNorm {
  return /lopdf/i.test(raw) ? "lopdf" : "hayro";
}

export interface TextSpan {
  text: string;
  bbox: Quad;
  fontSizePt: number;
  dir: TextDir;
}

export interface PageTextLayer {
  page: number;
  spans: TextSpan[];
  plainText: string;
  source: TextSource;
  hadUnmappedGlyphs: boolean;
}

export interface DecodedText {
  text: string;
  encoding: string;
  hadReplacementChars: boolean;
}

export interface MemoryStats {
  snapshotBytes: number;
  snapshotPinnedBytes: number;
  bitmapCacheBytes: number;
  inflightRenderBytes: number;
  queuedJobs: number;
  renderThreads: number;
  hayroSessionRebuilds: number;
}

export type ErrorCode =
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FORMAT"
  | "PARSE_FAILED"
  | "RENDER_TIMEOUT"
  | "BUDGET_EXCEEDED"
  | "SNAPSHOT_GONE"
  | "RENDER_CANCELLED"
  | "IO_ERROR"
  | "ENCODING_ERROR"
  | "INVALID_ARGUMENT";

export interface AppErrorPayload {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export const KIND_LABELS: Record<DocumentKind, { label: string; cn: string }> = {
  pdf: { label: "PDF", cn: "PDF 文档" },
  markdown: { label: "MD", cn: "Markdown" },
  text: { label: "TXT", cn: "纯文本" },
  docx: { label: "DOCX", cn: "Word 文档" },
  pptx: { label: "PPTX", cn: "演示文稿" },
  xlsx: { label: "XLSX", cn: "Excel 工作簿" },
  epub: { label: "EPUB", cn: "EPUB 电子书" },
  csv: { label: "CSV", cn: "CSV 表格" },
  code: { label: "CODE", cn: "代码文件" },
  html: { label: "HTML", cn: "网页文件" },
  image: { label: "IMG", cn: "图片" },
  unknown: { label: "FILE", cn: "未知文件" },
};

export function pdfMetaOf(meta: DocumentMeta): PdfDocumentInfo | null {
  return meta && typeof meta === "object" && "pdf" in meta ? meta.pdf : null;
}

export function textMetaOf(meta: DocumentMeta): { encoding: string; lineCount: number } | null {
  return meta && typeof meta === "object" && "text" in meta ? meta.text : null;
}

export function basicMetaOf(meta: DocumentMeta): { name: string; sizeBytes: number } | null {
  return meta && typeof meta === "object" && "basic" in meta ? meta.basic : null;
}

/** Standard DOM lib does not know custom Rotate literal -> URL param mapping. */
export function rotationParam(r: number): 0 | 90 | 180 | 270 {
  const n = ((Math.round(r / 90) * 90) % 360 + 360) % 360;
  return (n === 90 || n === 180 || n === 270 ? n : 0) as 0 | 90 | 180 | 270;
}



