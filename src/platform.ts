import { invoke } from "@tauri-apps/api/core";
import { normalizeKind as normalizeKindId, splitPath } from "./lib/recent";

export { splitPath };
export { formatTime } from "./lib/recent";

/** 是否运行在 Tauri 窗口里；浏览器里跑 `npm run dev` 时走演示 / 模拟数据。 */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Q02：IPC、CLI、前端、最近记录统一使用这一组稳定类型值。 */
export type DocKind = "pdf" | "docx" | "pptx" | "xlsx" | "md" | "txt" | "html" | "epub" | "unknown";

export interface DocumentInfo {
  path: string;
  name: string;
  kind: DocKind;
  size: number;
  pages?: number;
  /** 打开那一刻整份文件字节的稳定内容指纹（16 位小写 hex）；浏览器预览可不填。 */
  fingerprint?: string;
}

export interface PageSize {
  width: number;
  height: number;
}

/** PDF 页面里的一个文字矩形（pt，原点左上，已按旋转调整）。 */
export interface TextRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** PDF 页面里的一个可提取文字项。 */
export interface PdfTextItem {
  text: string;
  rect: TextRect;
  fontSize?: number;
  vertical: boolean;
}

/** 一页的 PDF 文本提取结果。 */
export interface PdfPageText {
  width: number;
  height: number;
  items: PdfTextItem[];
}

/** `open_document` 的返回值（Rust `OpenedDocument` 扁平序列化）。 */
export interface OpenedDocument extends DocumentInfo {
  docId: number;
  pageSizes?: PageSize[];
}

export interface ExtensionStatus {
  ext: string;
  progId?: string | null;
  current: string;
  isQuire: boolean;
  registered: boolean;
}

export interface OutlineNode {
  title: string;
  level: number;
  id?: string;
  page?: number;
  children?: OutlineNode[];
}

export interface MarkdownHtml {
  html: string;
  outline: OutlineNode[];
  blockedImages: number;
  blockedLinks: number;
}

export interface TextPayload {
  text: string;
  encoding: string;
  encodingLabel: string;
  certain: boolean;
}

/** 前端持有的一份已打开文档（桌面端是快照 id，浏览器预览是 File）。 */
export interface DocHandle {
  docId: number;
  info: DocumentInfo;
  file?: File;
  pageSizes?: PageSize[];
}

export const ASSOCIABLE = ["pdf", "docx", "pptx", "xlsx", "md", "txt"] as const;
export type AssociableExt = (typeof ASSOCIABLE)[number];

export const SUPPORTED_KINDS: DocKind[] = ["pdf", "docx", "pptx", "xlsx", "md", "txt"];

export const TEXT_ENCODINGS: { value: string; label: string }[] = [
  { value: "utf-8", label: "UTF-8" },
  { value: "gb18030", label: "GBK / GB18030" },
  { value: "utf-16le", label: "UTF-16 LE" },
  { value: "utf-16be", label: "UTF-16 BE" },
];

export const KIND_META: Record<DocKind, { label: string; cn: string; color: string }> = {
  pdf: { label: "PDF", cn: "PDF 文档", color: "#e0684b" },
  docx: { label: "DOCX", cn: "Word 文档", color: "#5b93e0" },
  pptx: { label: "PPTX", cn: "演示文稿", color: "#e3914f" },
  xlsx: { label: "XLSX", cn: "Excel 工作簿", color: "#58b184" },
  md: { label: "MD", cn: "Markdown", color: "#a78bfa" },
  txt: { label: "TXT", cn: "纯文本", color: "#a39c90" },
  html: { label: "HTML", cn: "网页文件", color: "#e0b356" },
  epub: { label: "EPUB", cn: "电子书", color: "#b08ae0" },
  unknown: { label: "FILE", cn: "未知文件", color: "#8b857c" },
};

export function normalizeKind(raw: string): DocKind {
  return normalizeKindId(raw) as DocKind;
}

/** #rrggbb → rgba(r,g,b,a)。 */
export function hexA(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 无边框窗口的最小化 / 最大化 / 关闭（浏览器预览下为空操作）。 */
export const winCtl = {
  async minimize(): Promise<void> {
    if (!isTauri) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().minimize();
  },
  async toggleMaximize(): Promise<void> {
    if (!isTauri) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().toggleMaximize();
  },
  async close(): Promise<void> {
    if (!isTauri) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  },
  /** 同步原生窗口主题（WebView2 默认底色 / 滚动条等）；浏览器预览为空操作。 */
  async setTheme(theme: "light" | "dark"): Promise<void> {
    if (!isTauri) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setTheme(theme);
    } catch {
      /* 权限或平台不支持时忽略：页面自身的 data-theme 已生效 */
    }
  },
};

export function kindMeta(kind: string) {
  return KIND_META[normalizeKind(kind)] ?? KIND_META.unknown;
}

export function kindFromName(name: string): DocKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "markdown" || ext === "mdown" || ext === "mkd") return "md";
  if ((ASSOCIABLE as readonly string[]).includes(ext)) return ext as DocKind;
  if (ext === "htm") return "html";
  if (ext === "text" || ext === "log") return "txt";
  return "unknown";
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

/* ------------------------------------------------------------------ */
/* 浏览器预览（非 Tauri）的演示 / 模拟数据                               */
/* ------------------------------------------------------------------ */

export const preview = !isTauri;

const DEMO_CURRENT: Record<string, string> = {
  pdf: "Microsoft Edge",
  docx: "WPS Office",
  xlsx: "Microsoft Excel",
  txt: "记事本",
};

/**
 * 浏览器预览里的四种默认应用状态（不读本机注册表）：
 * - pdf / docx / txt 初始由其他应用打开（other）；
 * - pptx / md / markdown 初始未设置（unset）；
 * - 点「模拟登记」后本次选中的类型变成已登记待设为默认（registered）；
 * - 再点「模拟设为默认」后变成已设为默认（quire）。
 */
const DEMO_PROG: Record<string, string | undefined> = {
  pdf: "MSEdgePDF",
  docx: "Kwps.Document.12",
  xlsx: "Excel.Sheet.12",
  txt: "txtfile",
};

const demoAdopted = new Set<string>();
let demoRegistered = new Set<string>();
const demoListeners = new Set<() => void>();

function demoNotify() {
  demoListeners.forEach((fn) => fn());
}

/** 浏览器预览专用：模拟用户在 Windows 设置里点了「设为默认值」。 */
export function demoAdopt(exts: string[]) {
  exts.forEach((ext) => demoAdopted.add(ext));
  demoNotify();
}

export function onDemoStatusChange(fn: () => void): () => void {
  demoListeners.add(fn);
  return () => demoListeners.delete(fn);
}

/* ---------------- 浏览器预览：迷你 Markdown 渲染（含锚点 id） ---------------- */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMd(s: string): string {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
}

function slugify(text: string, seen: Map<string, number>): string {
  const base = `h-${text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-")}`;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

export function demoMarkdown(md: string): MarkdownHtml {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const outline: OutlineNode[] = [];
  const seen = new Map<string, number>();
  let inCode = false;
  let codeBuf: string[] = [];
  let listBuf: string[] = [];
  let paraBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length) {
      out.push(`<p>${inlineMd(paraBuf.join(" "))}</p>`);
      paraBuf = [];
    }
  };
  const flushList = () => {
    if (listBuf.length) {
      out.push(`<ul>${listBuf.map((x) => `<li>${inlineMd(x)}</li>`).join("")}</ul>`);
      listBuf = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flushPara();
      flushList();
      if (!inCode) {
        inCode = true;
        codeBuf = [];
      } else {
        out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      flushList();
      const level = h[1].length;
      const title = h[2].replace(/[*_`]/g, "").trim();
      const id = slugify(title, seen);
      out.push(`<h${level} id="${escapeHtml(id)}">${inlineMd(title)}</h${level}>`);
      outline.push({ title, level, id });
      continue;
    }
    if (/^\s*\|/.test(line)) {
      flushPara();
      flushList();
      const rows: string[][] = [];
      let j = i;
      while (j < lines.length && /^\s*\|/.test(lines[j])) {
        const cells = lines[j]
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        j++;
      }
      i = j - 1;
      if (rows.length) {
        const [head, ...body] = rows;
        const th = head.map((c) => `<th>${inlineMd(c)}</th>`).join("");
        const tb = body
          .map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`)
          .join("");
        out.push(`<table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`);
      }
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      listBuf.push(line.replace(/^\s*[-*]\s+/, ""));
      continue;
    }
    if (line.trim() === "") {
      flushPara();
      flushList();
      continue;
    }
    if (line.startsWith("> ")) {
      flushPara();
      out.push(`<blockquote><p>${inlineMd(line.slice(2))}</p></blockquote>`);
      continue;
    }
    paraBuf.push(line.trim());
  }
  flushPara();
  flushList();
  if (inCode) out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  return { html: out.join("\n"), outline, blockedImages: 0, blockedLinks: 0 };
}

function demoDecode(buf: ArrayBuffer): TextPayload {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
    return { text, encoding: "utf-16le", encodingLabel: "UTF-16 LE", certain: true };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
    return { text, encoding: "utf-16be", encodingLabel: "UTF-16 BE", certain: true };
  }
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return { text, encoding: "utf-8", encodingLabel: "UTF-8", certain: true };
  } catch {
    /* try GB18030 */
  }
  try {
    const text = new TextDecoder("gb18030", { fatal: true }).decode(body);
    return { text, encoding: "gb18030", encodingLabel: "GBK / GB18030", certain: true };
  } catch {
    const text = new TextDecoder("utf-8").decode(body);
    return { text, encoding: "utf-8-lossy", encodingLabel: "UTF-8", certain: false };
  }
}

let syntheticDocId = -1;
export function nextSyntheticDocId(): number {
  syntheticDocId -= 1;
  return syntheticDocId;
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

export const api = {
  async appInfo(): Promise<{ version: string; exe: string; platform: string }> {
    if (!isTauri) return { version: "0.2.0-preview", exe: "浏览器预览（模拟数据）", platform: "web" };
    return invoke("app_info");
  },

  async openDocumentByPath(path: string): Promise<OpenedDocument> {
    return invoke("open_document", { path });
  },

  async releaseDocument(docId: number): Promise<void> {
    if (!isTauri || docId <= 0) return;
    await invoke("release_document", { docId });
  },

  async readText(doc: DocHandle, encoding?: string): Promise<TextPayload> {
    if (doc.file) {
      const buf = await doc.file.arrayBuffer();
      if (encoding) {
        const text = new TextDecoder(encoding === "gb18030" ? "gb18030" : encoding).decode(buf);
        const label = TEXT_ENCODINGS.find((e) => e.value === encoding)?.label ?? encoding;
        return { text, encoding, encodingLabel: label, certain: true };
      }
      return demoDecode(buf);
    }
    return invoke<TextPayload>("read_text", { docId: doc.docId, encoding: encoding ?? null });
  },

  async readBytes(doc: DocHandle): Promise<ArrayBuffer> {
    if (doc.file) return doc.file.arrayBuffer();
    const buf = await invoke<ArrayBuffer | number[]>("read_bytes", { docId: doc.docId });
    if (buf instanceof ArrayBuffer) return buf;
    return new Uint8Array(buf).buffer;
  },

  async markdownHtml(text: string): Promise<MarkdownHtml> {
    if (isTauri) return invoke<MarkdownHtml>("markdown_html", { text });
    return demoMarkdown(text);
  },

  /** 渲染 PDF 某页为 PNG；浏览器预览返回 null（由界面提示需要桌面端）。 */
  async renderPdfPage(doc: DocHandle, page: number, scale: number): Promise<ArrayBuffer | null> {
    if (!isTauri || doc.docId <= 0) return null;
    const buf = await invoke<ArrayBuffer | number[]>("render_pdf_page", {
      docId: doc.docId,
      page,
      scale,
    });
    if (buf instanceof ArrayBuffer) return buf;
    return new Uint8Array(buf).buffer;
  },

  /** 提取 PDF 某页的文字与位置；浏览器预览返回 null（扫描页 items 为空）。 */
  async pdfPageText(doc: DocHandle, page: number): Promise<PdfPageText | null> {
    if (!isTauri || doc.docId <= 0) return null;
    return invoke<PdfPageText>("pdf_page_text", { docId: doc.docId, page });
  },

  async defaultsStatus(exts: string[]): Promise<ExtensionStatus[]> {
    if (isTauri) return invoke<ExtensionStatus[]>("defaults_status", { exts });
    return exts.map((ext) => {
      const adopted = demoAdopted.has(ext);
      const registered = demoRegistered.has(ext);
      const progId = adopted ? "Quire.Document" : DEMO_PROG[ext];
      return {
        ext,
        progId,
        current: adopted ? "Quire" : progId ? (DEMO_CURRENT[ext] ?? "其他应用") : "未设置",
        isQuire: adopted,
        registered,
      };
    });
  },

  async registerAssociations(exts: string[]): Promise<void> {
    if (!isTauri) {
      exts.forEach((e) => demoRegistered.add(e));
      return;
    }
    await invoke("register_associations", { exts });
  },

  /** 打开 Windows 设置里 Quire 的「默认应用」专属页；浏览器预览为空操作。 */
  async openDefaultAppsSettings(): Promise<void> {
    if (!isTauri) return;
    await invoke("open_default_apps_settings");
  },

  async openExternal(url: string): Promise<void> {
    if (!isTauri) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    await invoke("open_external", { url });
  },

  async takePendingFiles(): Promise<string[]> {
    if (!isTauri) return [];
    return invoke<string[]>("take_pending_files");
  },

  /** 选择文件（支持多选）。 */
  async pickFiles(): Promise<string[]> {
    if (!isTauri) return [];
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: true,
      title: "用 Quire 打开",
      filters: [
        {
          name: "支持的文档",
          extensions: ["pdf", "docx", "pptx", "xlsx", "md", "markdown", "txt"],
        },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (typeof selected === "string") return [selected];
    if (Array.isArray(selected)) return selected.filter((x): x is string => typeof x === "string");
    return [];
  },

  /** 监听二次启动唤醒（不带路径：收到后调用 takePendingFiles 取队列）。 */
  async onOpenFiles(handler: () => void): Promise<() => void> {
    if (!isTauri) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen("quire:open-files", () => handler());
  },

  /** 监听窗口拖放：onEnter/onLeave 用于落点提示，onDrop 处理真实路径。 */
  async onDragDrop(
    handlers: { onDrop: (paths: string[]) => void; onEnter?: () => void; onLeave?: () => void } | ((paths: string[]) => void),
  ): Promise<() => void> {
    if (!isTauri) return () => {};
    const h = typeof handlers === "function" ? { onDrop: handlers } : handlers;
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    return getCurrentWebview().onDragDropEvent((event) => {
      const t = event.payload.type;
      if (t === "enter" || t === "over") h.onEnter?.();
      else if (t === "leave") h.onLeave?.();
      else if (t === "drop" && event.payload.paths.length) {
        h.onLeave?.();
        h.onDrop(event.payload.paths);
      }
    });
  },
};