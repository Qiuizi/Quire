export type NewDocKind = "markdown" | "text" | "docx" | "xlsx" | "csv";
export interface CreateDocumentResult { path: string; kind: string; fingerprint: string; }
export const NEW_DOC_TYPES: Array<{ kind: NewDocKind; label: string; ext: string; templates: Array<{ id: string; label: string }> }> = [
  { kind: "markdown", label: "Markdown", ext: ".md", templates: [{ id: "blank", label: "空白" }, { id: "readingNotes", label: "读书笔记" }, { id: "meetingNotes", label: "会议纪要" }] },
  { kind: "text", label: "纯文本", ext: ".txt", templates: [{ id: "blank", label: "空白" }] },
  { kind: "docx", label: "DOCX", ext: ".docx", templates: [{ id: "blank", label: "空白" }, { id: "readingNotes", label: "读书笔记" }, { id: "meetingNotes", label: "会议纪要" }] },
  { kind: "xlsx", label: "XLSX", ext: ".xlsx", templates: [{ id: "blank", label: "空白" }] },
  { kind: "csv", label: "CSV", ext: ".csv", templates: [{ id: "blank", label: "空白" }] },
];
export function defaultFileName(kind: NewDocKind): string {
  return `未命名文档${NEW_DOC_TYPES.find((t) => t.kind === kind)?.ext ?? ""}`;
}
export function numberedPath(path: string, n: number): string {
  if (n <= 1) return path;
  const m = path.match(/^(.*?)(\.[^./\\]+)$/);
  return m ? `${m[1]} (${n})${m[2]}` : `${path} (${n})`;
}
export function filtersForKind(kind: NewDocKind): Array<{ name: string; extensions: string[] }> {
  const t = NEW_DOC_TYPES.find((x) => x.kind === kind)!;
  return [{ name: t.label, extensions: [t.ext.slice(1)] }];
}
export function describeNewDocError(e: unknown): { message: string; reason?: string } {
  const err = e as { code?: string; details?: { reason?: string }; message?: string };
  if (err?.code === "TARGET_EXISTS") return { message: "已有同名文件" };
  if (err?.code === "INVALID_ARGUMENT" && err.details?.reason === "extensionMismatch") return { message: "扩展名与类型不符", reason: "extensionMismatch" };
  if (err?.code === "INVALID_ARGUMENT" && err.details?.reason === "unknownTemplate") return { message: "模板不可用", reason: "unknownTemplate" };
  if (err?.code === "SAVE_FAILED") return { message: "保存失败，可重试" };
  if (err?.code === "DISK_FULL") return { message: "磁盘空间不足，可重试" };
  return { message: "创建失败，可重试" };
}

export interface ImageInfo { format: "png"|"jpeg"|"webp"|"gif"|"bmp"|"svg"; width:number; height:number; rawWidth:number; rawHeight:number; exifOrientation:number; animated:boolean; frameCount:number; hasAlpha:boolean; sizeBytes:number; needsDownsample:boolean; displayUrl:string; originalUrl:string; screenUrl:string|null; rawUrl:string|null; thumbUrl:string; svg:{ rasterUrl:string; sanitizedUrl:string; strippedScripts:number; blockedExternal:number }|null; warnings:string[]; }
export interface ImageSiblingItem { path:string; name:string; format:ImageInfo["format"]; sizeBytes:number; mtime:string; }
export interface ImageSiblings { sort:"natural"|"name"|"mtime"; currentIndex:number; items:ImageSiblingItem[]; warnings:string[]; }
export const IMAGE_TOOLBAR_MAX_CONTROLS = 16;
export function imageErrorText(code?: string): string {
  switch (code) {
    case "IMAGE_TOO_LARGE": return "图片尺寸过大，无法打开";
    case "FILE_TOO_LARGE": return "图片文件过大，无法打开";
    case "PARSE_FAILED": return "图片已损坏或无法读取";
    case "UNSUPPORTED_FORMAT": return "暂不支持这种图片格式";
    default: return "图片无法打开";
  }
}
export function fitZoom(iw: number, ih: number, cw: number, ch: number): number {
  if (iw <= 0 || ih <= 0 || cw <= 0 || ch <= 0) return 1;
  return Math.min(1, Math.max(0.05, Math.min(cw / iw, ch / ih)));
}
/** Fit-to-window zoom using the real measured canvas box; returns null until the box is laid out. */
export function fitZoomForBox(iw: number, ih: number, box: { w: number; h: number }, stripOpen: boolean): number | null {
  if (iw <= 0 || ih <= 0 || box.w <= 0 || box.h <= 0) return null;
  const cw = box.w - 24;
  const ch = box.h - (stripOpen ? 96 : 24);
  if (cw <= 0 || ch <= 0) return null;
  return fitZoom(iw, ih, cw, ch);
}
export function clampZoom(z: number): number { return Math.min(8, Math.max(0.05, z)); }
export function formatZoom(z: number): string { return `${Math.round(z * 100)}%`; }
export function nextRotation(r: 0|1|2|3, delta: -1|1): 0|1|2|3 { return (((r + delta) % 4 + 4) % 4) as 0|1|2|3; }
export function formatLabel(f: ImageInfo["format"]): string { return f === "jpeg" ? "JPG" : f.toUpperCase(); }
export function frameAtElapsed(elapsedMs: number, frameCount: number, avgFrameMs = 100): number { if (frameCount <= 1 || avgFrameMs <= 0) return 0; return Math.floor(elapsedMs / avgFrameMs) % frameCount; }


export interface XlsxViewInfo { sheetIndex: number; frozen: { rows: number; cols: number }; autoFilter: boolean; autoFilterRef: string | null; printTitleRows?: number; }
export function parseRangeRef(ref: string | null): { r1: number; c1: number; r2: number; c2: number } | null {
  if (!ref) return null;
  const m = ref.replace(/\$/g, "").toUpperCase().match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
  if (!m) return null;
  const col = (s: string) => { let n = 0; for (const ch of s) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
  return { r1: Math.min(+m[2], +m[4]), c1: Math.min(col(m[1]), col(m[3])), r2: Math.max(+m[2], +m[4]), c2: Math.max(col(m[1]), col(m[3])) };
}
export function colName(c: number): string { let n = c, out = ""; while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); } return out; }
export interface XlsxFilterState { column: number; selected: string[] | null; contains: string; }
export function filterKey(v: unknown): string { return v == null ? "" : typeof v === "number" ? String(v) : String(v); }
export function rowMatchesFilter(values: Record<number, string>, f: XlsxFilterState): boolean {
  const v = values[f.column] ?? "";
  if (f.contains.trim() && !v.toLowerCase().includes(f.contains.trim().toLowerCase())) return false;
  return f.selected === null || f.selected.includes(v);
}
export function visibleRows(rows: Record<number, string>[], filter: XlsxFilterState | null): boolean[] {
  return rows.map((r) => !filter || rowMatchesFilter(r, filter));
}
export function filterColumnValues(rows: Record<number, string>[], column: number): string[] {
  return [...new Set(rows.map((r) => r[column] ?? ""))];
}
export interface SelectionStats { count: number; numericCount: number; sum: number; average: number | null; }
export function selectionStats(values: Array<{ valueType?: string; value?: unknown; display?: string; visible?: boolean }>): SelectionStats {
  const shown = values.filter((v) => v.visible !== false);
  const nums = shown.filter((v) => v.valueType === "number" && typeof v.value === "number").map((v) => v.value as number);
  const sum = nums.reduce((a, b) => a + b, 0);
  return { count: shown.length, numericCount: nums.length, sum, average: nums.length ? sum / nums.length : null };
}
export function formatStats(s: SelectionStats): string { return `计数 ${s.count} · 数值 ${s.numericCount} · 求和 ${Number.isFinite(s.sum) ? s.sum : "—"} · 平均值 ${s.average == null ? "—" : s.average}`; }
export function frozenDividers(v: XlsxViewInfo): { rows: number; cols: number } { return { rows: Math.max(0, v.frozen.rows), cols: Math.max(0, v.frozen.cols) }; }
