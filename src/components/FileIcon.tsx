/**
 * 统一的折角纸形文件类型图标：纸页轮廓描边 + 底部类型后缀小字。
 * 描边 / 文字颜色走主题 CSS 变量 `--kind-<id>`，回退值为日间配色；
 * 夜间配色在主题里覆盖同名变量。
 *
 * M3-Fix: 顶部 Tab 传入路径/文件名，EPUB / CSV / 代码语言显示真实后缀角标（如 RS / TS），不再落成 FILE。
 */

type KindId = "md" | "pdf" | "xlsx" | "pptx" | "docx" | "txt" | "epub" | "csv" | "code" | "unknown";

interface BadgeMeta {
  day: string;
  night: string;
  label: string;
  labelSize: number;
}

const KIND_META: Record<KindId, BadgeMeta> = {
  md: { day: "#2F6FED", night: "#7EA6FF", label: "MD", labelSize: 6.4 },
  pdf: { day: "#E0563F", night: "#FF7A63", label: "PDF", labelSize: 6.0 },
  xlsx: { day: "#1EA56B", night: "#4ECB8F", label: "XLS", labelSize: 6.0 },
  pptx: { day: "#8B5CF6", night: "#B59BFF", label: "PPT", labelSize: 6.0 },
  docx: { day: "#2F6FED", night: "#7EA6FF", label: "DOC", labelSize: 5.8 },
  txt: { day: "#7C8799", night: "#A9B1C2", label: "TXT", labelSize: 5.6 },
  epub: { day: "#9A6B2F", night: "#D8A45E", label: "EPUB", labelSize: 4.8 },
  csv: { day: "#1E8A6E", night: "#4ECBA5", label: "CSV", labelSize: 5.6 },
  code: { day: "#6F5AA8", night: "#A993E3", label: "CODE", labelSize: 4.4 },
  unknown: { day: "#7C8799", night: "#A9B1C2", label: "FILE", labelSize: 5.2 },
};

const CODE_LANGUAGE_LABELS: Record<string, string> = {
  rs: "RS",
  ts: "TS",
  tsx: "TS",
  js: "JS",
  jsx: "JS",
  mjs: "JS",
  cjs: "JS",
  py: "PY",
  go: "GO",
  java: "JAVA",
  kt: "KT",
  c: "C",
  h: "H",
  cc: "CPP",
  cpp: "CPP",
  cxx: "CPP",
  cs: "C#",
  rb: "RB",
  php: "PHP",
  swift: "SWIFT",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  xml: "XML",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  sh: "SH",
  bash: "SH",
  zsh: "SH",
  ps1: "PS1",
  sql: "SQL",
  lua: "LUA",
  vue: "VUE",
};

function fitLabelSize(label: string, preferred: number): number {
  if (label.length >= 5) return Math.min(preferred, 4.1);
  if (label.length === 4) return Math.min(preferred, 4.8);
  if (label.length === 3) return Math.min(preferred, 5.6);
  return preferred;
}

function resolveBadge(raw: string): { id: KindId; meta: BadgeMeta } {
  const text = String(raw ?? "").trim();
  const base = text.replace(/\\/g, "/").split("/").pop() ?? text;
  const lower = base.toLowerCase();
  const ext = lower.includes(".") ? (lower.split(".").pop() ?? "") : lower;
  if (ext === "markdown" || ext === "mdown" || ext === "mkd" || ext === "md") return { id: "md", meta: KIND_META.md };
  if (ext === "pdf") return { id: "pdf", meta: KIND_META.pdf };
  if (ext === "xlsx" || ext === "xls") return { id: "xlsx", meta: KIND_META.xlsx };
  if (ext === "pptx" || ext === "ppt") return { id: "pptx", meta: KIND_META.pptx };
  if (ext === "docx" || ext === "doc") return { id: "docx", meta: KIND_META.docx };
  if (ext === "txt" || ext === "text" || ext === "log") return { id: "txt", meta: KIND_META.txt };
  if (ext === "epub") return { id: "epub", meta: KIND_META.epub };
  if (ext === "csv" || ext === "tsv") return { id: "csv", meta: KIND_META.csv };
  if (ext === "code") return { id: "code", meta: KIND_META.code };
  const languageLabel = CODE_LANGUAGE_LABELS[ext];
  if (languageLabel) {
    const meta: BadgeMeta = {
      ...KIND_META.code,
      label: languageLabel,
      labelSize: fitLabelSize(languageLabel, 6.2),
    };
    return { id: "code", meta };
  }
  return { id: "unknown", meta: KIND_META.unknown };
}

/** 返回用于图标角标的文本（路径、文件名或 kind token 均可）。 */
export function fileBadgeLabel(kind: string): string {
  return resolveBadge(kind).meta.label;
}

/** 返回类型对应的日间回退色（hex）；夜间请在主题里覆盖 `--kind-<id>`。 */
export function kindColor(kind: string): string {
  return resolveBadge(kind).meta.day;
}

export default function FileIcon({
  kind,
  size = 20,
  className,
}: {
  kind: string;
  size?: number;
  className?: string;
}) {
  const { id, meta } = resolveBadge(kind);
  const color = `var(--kind-${id}, ${meta.day})`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* 折角纸页轮廓 */}
      <path
        d="M6.4 3 H14 L18.8 7.8 V20.6 A1.8 1.8 0 0 1 17 22.4 H6.4 A1.8 1.8 0 0 1 4.6 20.6 V4.8 A1.8 1.8 0 0 1 6.4 3 Z"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 折角折线 */}
      <path
        d="M14 3 V7.8 H18.8"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 类型后缀小字 */}
      <text
        x="12"
        y="17.6"
        textAnchor="middle"
        fontSize={meta.labelSize}
        fontWeight={700}
        letterSpacing="0.15"
        fill={color}
        fontFamily="system-ui, -apple-system, 'Segoe UI', sans-serif"
      >
        {meta.label}
      </text>
    </svg>
  );
}