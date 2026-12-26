import { invoke } from "@tauri-apps/api/core";

/** 是否运行在 Tauri 窗口里；浏览器里跑 `npm run dev` 时走演示数据。 */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface DocumentInfo {
  path: string;
  name: string;
  kind: string;
  size: number;
  pages?: number;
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
  page?: number;
  children?: OutlineNode[];
}

export interface MarkdownHtml {
  html: string;
  outline: OutlineNode[];
}

/** 一个已打开的文档：桌面端是路径，浏览器预览模式是 File。 */
export interface OpenedDoc {
  info: DocumentInfo;
  file?: File;
}

export const ASSOCIABLE = ["pdf", "docx", "pptx", "xlsx", "md", "txt"] as const;
export type AssociableExt = (typeof ASSOCIABLE)[number];

export const KIND_META: Record<
  string,
  { label: string; cn: string; color: string }
> = {
  pdf: { label: "PDF", cn: "便携文档", color: "#e0684b" },
  docx: { label: "DOCX", cn: "Word 文档", color: "#5b93e0" },
  pptx: { label: "PPTX", cn: "演示文稿", color: "#e3914f" },
  xlsx: { label: "XLSX", cn: "Excel 工作簿", color: "#58b184" },
  md: { label: "MD", cn: "Markdown", color: "#a78bfa" },
  txt: { label: "TXT", cn: "纯文本", color: "#a39c90" },
  html: { label: "HTML", cn: "网页文件", color: "#e0b356" },
  epub: { label: "EPUB", cn: "电子书", color: "#b08ae0" },
  unknown: { label: "FILE", cn: "未知文件", color: "#8b857c" },
};

/** #rrggbb → rgba(r,g,b,a)，给图标底色做 18% 左右的半透明着色。 */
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
};

export function kindMeta(kind: string) {
  return KIND_META[kind] ?? KIND_META.unknown;
}

export function kindFromName(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "markdown" || ext === "mdown" || ext === "mkd") return "md";
  if (ASSOCIABLE.includes(ext as AssociableExt)) return ext;
  if (ext === "htm") return "html";
  if (ext === "text" || ext === "log") return "txt";
  return "unknown";
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ */
/* 浏览器演示模式的数据（非 Tauri 时使用）                              */
/* ------------------------------------------------------------------ */

const DEMO_CURRENT: Record<string, string> = {
  pdf: "Microsoft Edge",
  docx: "WPS Office",
  pptx: "WPS 演示",
  xlsx: "Microsoft Excel",
  md: "VS Code",
  txt: "记事本",
};

const demoAdopted = new Set<string>();
let demoRegistered = false;
const demoListeners = new Set<() => void>();

function demoNotify() {
  demoListeners.forEach((fn) => fn());
}

/** 浏览器预览模式专用：模拟用户在 Windows 设置里点了「设为默认值」。 */
export function demoAdopt(exts: string[]) {
  exts.forEach((ext) => demoAdopted.add(ext));
  demoNotify();
}

export function onDemoStatusChange(fn: () => void): () => void {
  demoListeners.add(fn);
  return () => demoListeners.delete(fn);
}

/* ------------------------------------------------------------------ */
/* 一个够用的迷你 Markdown 渲染器，仅用于浏览器预览模式                  */
/* ------------------------------------------------------------------ */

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

function demoMarkdown(md: string): { html: string; outline: OutlineNode[] } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const outline: OutlineNode[] = [];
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
      const title = h[2].trim();
      out.push(`<h${level}>${inlineMd(title)}</h${level}>`);
      outline.push({ title, level });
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
  return { html: out.join("\n"), outline };
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

export const api = {
  async appInfo(): Promise<{ version: string; exe: string; platform: string }> {
    if (!isTauri) return { version: "0.1.0", exe: "浏览器预览", platform: "web" };
    return invoke("app_info");
  },

  async openDocumentByPath(path: string): Promise<DocumentInfo> {
    return invoke("open_document", { path });
  },

  async readText(doc: OpenedDoc): Promise<string> {
    if (doc.file) return doc.file.text();
    return invoke("read_text", { path: doc.info.path });
  },

  async readBytes(doc: OpenedDoc): Promise<ArrayBuffer> {
    if (doc.file) return doc.file.arrayBuffer();
    const buf = await invoke<ArrayBuffer | number[]>("read_bytes", {
      path: doc.info.path,
    });
    if (buf instanceof ArrayBuffer) return buf;
    return new Uint8Array(buf).buffer;
  },

  async markdownHtml(text: string): Promise<MarkdownHtml> {
    if (isTauri) return invoke("markdown_html", { text });
    return demoMarkdown(text);
  },

  /** 渲染 PDF 某页为 PNG；浏览器模式返回 null。 */
  async renderPdfPage(
    doc: OpenedDoc,
    page: number,
    scale: number,
  ): Promise<ArrayBuffer | null> {
    if (!isTauri) return null;
    return invoke("render_pdf_page", { path: doc.info.path, page, scale });
  },

  async defaultsStatus(exts: string[]): Promise<ExtensionStatus[]> {
    if (isTauri) return invoke("defaults_status", { exts });
    return exts.map((ext) => {
      const adopted = demoAdopted.has(ext);
      return {
        ext,
        progId: adopted ? "Quire.Document" : null,
        current: adopted ? "Quire" : (DEMO_CURRENT[ext] ?? "未设置"),
        isQuire: adopted,
        registered: demoRegistered,
      };
    });
  },

  async registerAssociations(exts: string[]): Promise<void> {
    if (!isTauri) {
      demoRegistered = true;
      return;
    }
    await invoke("register_associations", { exts });
  },

  /** 打开 Windows 设置里 Quire 的「默认应用」专属页；浏览器模式为空操作。 */
  async openDefaultAppsSettings(): Promise<void> {
    if (!isTauri) return;
    await invoke("open_default_apps_settings");
  },

  async takePendingFiles(): Promise<string[]> {
    if (!isTauri) return [];
    return invoke("take_pending_files");
  },

  async pickFile(): Promise<string | null> {
    if (!isTauri) return null;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      title: "用 Quire 打开",
      filters: [
        {
          name: "支持的文档",
          extensions: ["pdf", "docx", "pptx", "xlsx", "md", "markdown", "txt"],
        },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    return typeof selected === "string" ? selected : null;
  },

  /** 监听二次启动 / 双击文件传来的路径。 */
  async onOpenFiles(handler: (files: string[]) => void): Promise<() => void> {
    if (!isTauri) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<string[]>("quire:open-files", (e) => handler(e.payload));
  },

  /** 监听窗口拖放。 */
  async onDragDrop(handler: (paths: string[]) => void): Promise<() => void> {
    if (!isTauri) return () => {};
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    return getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "drop" && event.payload.paths.length) {
        handler(event.payload.paths);
      }
    });
  },
};