import type { DocumentKind } from "../services/contract";
import { normalizeKind as normalizeLegacyKind, splitPath } from "./recent";

export { splitPath };
export { formatTime } from "./recent";

export type AssociableExt = string;

export const KIND_META: Record<string, { label: string; cn: string }> = {
  pdf: { label: "PDF", cn: "PDF 文档" },
  docx: { label: "DOCX", cn: "Word 文档" },
  pptx: { label: "PPTX", cn: "演示文稿" },
  xlsx: { label: "XLSX", cn: "Excel 工作簿" },
  md: { label: "MD", cn: "Markdown" },
  markdown: { label: "MD", cn: "Markdown" },
  txt: { label: "TXT", cn: "纯文本" },
  text: { label: "TXT", cn: "纯文本" },
  html: { label: "HTML", cn: "网页文件" },
  htm: { label: "HTML", cn: "网页文件" },
  epub: { label: "EPUB", cn: "电子书" },
  csv: { label: "CSV", cn: "CSV 表格" },
  tsv: { label: "TSV", cn: "TSV 表格" },
  code: { label: "CODE", cn: "代码文件" },
  image: { label: "IMG", cn: "图片" },
  unknown: { label: "FILE", cn: "未知文件" },
};

/** Recent/progress/bookmark storage still uses legacy md/txt tokens. */
export function legacyKind(kind: string): string {
  const k = normalizeLegacyKind(kind);
  return k;
}

/** Map backend/contract kinds and legacy kinds into the M1 contract enum. */
export function canonicalKind(kind: string): string {
  const k = String(kind ?? "").trim().toLowerCase();
  if (k === "md" || k === "markdown" || k === "mdown" || k === "mkd") return "markdown";
  if (k === "txt" || k === "text" || k === "log") return "text";
  if (k === "tsv") return "csv";
  if (k === "image") return "image";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "tif", "tiff", "ico", "heic", "heif", "avif"].includes(k)) return "image";
  if (k === "html" || k === "htm") return "html";
  if (["rs", "py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "java", "kt", "c", "h", "cc", "cpp", "cxx", "cs", "rb", "php", "swift", "json", "yaml", "yml", "toml", "xml", "css", "scss", "sh", "bash", "zsh", "ps1", "sql", "lua", "vue", "code"].includes(k)) return "code";
  return k || "unknown";
}

export function contractKind(kind: string): DocumentKind {
  const k = String(kind ?? "").trim().toLowerCase();
  if (k === "md" || k === "markdown" || k === "mdown" || k === "mkd") return "markdown";
  if (k === "txt" || k === "text" || k === "log") return "text";
  if (k === "pdf" || k === "docx" || k === "pptx" || k === "xlsx" || k === "epub" || k === "csv" || k === "html" || k === "htm" || k === "image") return k === "htm" ? "html" : k;
  if (["rs", "py", "ts", "tsx", "js", "jsx", "go", "java", "c", "cpp", "h", "json", "yaml", "yml", "toml", "xml", "css", "sh", "sql"].includes(k)) return "code";
  return "unknown";
}

export function kindMeta(kind: string): { label: string; cn: string } {
  return KIND_META[String(kind ?? "").toLowerCase()] ?? KIND_META.unknown;
}

export function kindFromName(name: string): DocumentKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return contractKind(ext);
}

export function formatSize(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fileExtLabel(name: string, fallback: string): string {
  const raw = name.includes(".") ? name.split(".").pop() ?? "" : "";
  return raw && raw.length <= 5 ? raw.toUpperCase() : fallback;
}

export function hexA(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/* v0.4.0 E: grouped default-app onboarding. ASSOCIABLE keeps the flat list of backend keys. */
export interface AssociableItem { key: string; label: string; ext?: string; defaultOn: boolean; }
export interface AssociableGroup { id: string; label: string; items: AssociableItem[]; expandable?: boolean; }
export const CODE_ASSOCIABLE_EXTENSIONS = [
  "rs", "py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "java", "kt", "c", "h", "cc", "cpp", "cxx",
  "cs", "rb", "php", "swift", "json", "yaml", "yml", "toml", "xml", "css", "scss", "sh", "bash", "zsh", "ps1", "sql", "lua", "vue",
];
export const ASSOCIABLE_GROUPS: AssociableGroup[] = [
  { id: "documents", label: "文档", items: [
    { key: "pdf", label: "PDF", ext: "pdf", defaultOn: true },
    { key: "docx", label: "DOCX", ext: "docx", defaultOn: true },
    { key: "pptx", label: "PPTX", ext: "pptx", defaultOn: true },
    { key: "xlsx", label: "XLSX", ext: "xlsx", defaultOn: false },
  ] },
  { id: "notes", label: "笔记与文本", items: [
    { key: "md", label: "Markdown", ext: "md", defaultOn: true },
    { key: "txt", label: "纯文本", ext: "txt", defaultOn: false },
  ] },
  { id: "ebooks", label: "电子书与网页", items: [
    { key: "epub", label: "EPUB", ext: "epub", defaultOn: false },
    { key: "html", label: "HTML", ext: "html", defaultOn: false },
  ] },
  { id: "tables", label: "数据表", items: [
    { key: "csv", label: "CSV / TSV", ext: "csv", defaultOn: false },
  ] },
  { id: "code", label: "代码", expandable: true, items: [
    { key: "code", label: "代码文件", defaultOn: false },
  ] },
];
export const ASSOCIABLE = ASSOCIABLE_GROUPS.flatMap((g) => g.items.map((it) => it.key));
export const DEFAULT_ASSOCIABLE = ["pdf", "docx", "pptx", "md"];
export type AssociableKey = string;

export function defaultAssociableSelected(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of ASSOCIABLE) out[key] = DEFAULT_ASSOCIABLE.includes(key);
  return out;
}

/** 读取旧设置：仅旧键存在时保留旧勾选，新键默认不勾；无旧设置时默认四项。 */
export function loadAssociableSelected(storage?: Pick<Storage, "getItem">): Record<string, boolean> {
  try {
    const st = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = st?.getItem("quire.types.v1");
    if (raw) {
      const arr: unknown = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const out: Record<string, boolean> = {};
        for (const key of ASSOCIABLE) out[key] = arr.includes(key);
        if (Object.values(out).some(Boolean)) return out;
      }
    }
  } catch { /* ignore */ }
  return defaultAssociableSelected();
}

export function groupSelectionState(group: AssociableGroup, selected: Record<string, boolean>): "checked" | "unchecked" | "indeterminate" {
  const n = group.items.filter((it) => selected[it.key]).length;
  if (n === 0) return "unchecked";
  if (n === group.items.length) return "checked";
  return "indeterminate";
}



