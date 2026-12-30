import type { DocumentKind } from "../services/contract";
import { normalizeKind as normalizeLegacyKind, splitPath } from "./recent";

export { splitPath };
export { formatTime } from "./recent";

export const ASSOCIABLE = ["pdf", "docx", "pptx", "xlsx", "md", "txt"] as const;
export type AssociableExt = (typeof ASSOCIABLE)[number];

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
  epub: { label: "EPUB", cn: "电子书" },
  csv: { label: "CSV", cn: "CSV 表格" },
  tsv: { label: "TSV", cn: "TSV 表格" },
  code: { label: "CODE", cn: "代码文件" },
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
  if (k === "html" || k === "htm") return "code";
  if (["rs", "py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "java", "kt", "c", "h", "cc", "cpp", "cxx", "cs", "rb", "php", "swift", "json", "yaml", "yml", "toml", "xml", "css", "scss", "sh", "bash", "zsh", "ps1", "sql", "lua", "vue", "code"].includes(k)) return "code";
  return k || "unknown";
}

export function contractKind(kind: string): DocumentKind {
  const k = String(kind ?? "").trim().toLowerCase();
  if (k === "md" || k === "markdown" || k === "mdown" || k === "mkd") return "markdown";
  if (k === "txt" || k === "text" || k === "log") return "text";
  if (k === "pdf" || k === "docx" || k === "pptx" || k === "xlsx" || k === "epub" || k === "csv") return k;
  if (["rs", "py", "ts", "tsx", "js", "jsx", "go", "java", "c", "cpp", "h", "json", "yaml", "yml", "toml", "xml", "html", "css", "sh", "sql"].includes(k)) return "code";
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
