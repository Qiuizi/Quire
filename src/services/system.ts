//! Non-document system commands kept from the M1-T4 backend:
//! app_info / defaults_status / register_associations / open_default_apps_settings /
//! open_external / take_pending_files, plus file picking and OS open/drag events.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { isTauri, preview } from "./env";
import { registerPreviewFile } from "./preview";

export { isTauri, preview };
export { ASSOCIABLE, ASSOCIABLE_GROUPS, CODE_ASSOCIABLE_EXTENSIONS, DEFAULT_ASSOCIABLE, groupSelectionState, loadAssociableSelected, kindMeta, formatSize, type AssociableExt } from "../lib/kind";
export { errorMessage } from "./errors";

export interface ExtensionStatus {
  ext: string;
  progId?: string | null;
  current: string;
  isQuire: boolean;
  registered: boolean;
}

const DEMO_CURRENT: Record<string, string> = {
  pdf: "Microsoft Edge",
  docx: "WPS Office",
  xlsx: "Microsoft Excel",
  txt: "记事本",
};
const DEMO_PROG: Record<string, string | undefined> = {
  pdf: "MSEdgePDF",
  docx: "Kwps.Document.12",
  xlsx: "Excel.Sheet.12",
  txt: "txtfile",
};
const demoAdopted = new Set<string>();
const demoRegistered = new Set<string>();
const demoListeners = new Set<() => void>();

export function demoAdopt(exts: string[]): void {
  exts.forEach((ext) => demoAdopted.add(ext));
  demoListeners.forEach((fn) => fn());
}

export function onDemoStatusChange(fn: () => void): () => void {
  demoListeners.add(fn);
  return () => demoListeners.delete(fn);
}

export const api = {
  async appInfo(): Promise<{ version: string; exe: string; platform: string }> {
    if (!isTauri) return { version: "0.2.0-preview", exe: "浏览器预览（模拟数据）", platform: "web" };
    return invoke("app_info");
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
  async openDefaultAppsSettings(): Promise<void> {
    if (!isTauri) return;
    await invoke("open_default_apps_settings");
  },
  async openExternal(url: string): Promise<void> {
    if (!isTauri) return;
    await invoke("open_external", { url });
  },
  async takePendingFiles(): Promise<string[]> {
    if (!isTauri) return [];
    return invoke<string[]>("take_pending_files");
  },
};

const PICK_FILTERS = [
  { name: "所有支持的文件", extensions: ["pdf", "docx", "pptx", "xlsx", "md", "markdown", "txt"] },
];

export async function pickFiles(): Promise<string[]> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, directory: false, filters: PICK_FILTERS });
    if (!picked) return [];
    return Array.isArray(picked) ? picked : [picked];
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".pdf,.docx,.pptx,.xlsx,.md,.markdown,.txt";
    input.style.display = "none";
    let settled = false;
    const done = (paths: string[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(paths);
    };
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])];
      done(files.map((f) => registerPreviewFile(f)));
    });
    input.addEventListener("cancel", () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** Native open dialog restricted to PDF files (used by PDF page-management merge). */
export async function pickPdfFiles(): Promise<string[]> {
  if (!isTauri) return [];
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!picked) return [];
    return Array.isArray(picked) ? picked : [picked];
  } catch {
    return [];
  }
}

/** Native save dialog for M2 exports (annotations Markdown). Returns null when cancelled or in browser preview. */
export async function pickSavePath(defaultName: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> {
  if (!isTauri) return null;
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const picked = await save({
      defaultPath: defaultName,
      filters: filters ?? [{ name: "Markdown", extensions: ["md"] }],
    });
    return typeof picked === "string" && picked ? picked : null;
  } catch {
    return null;
  }
}

/** Register browser-preview dropped files; returns synthetic paths usable by workspaceStore.openPath. */
export function registerDroppedFiles(files: File[]): string[] {
  return files.map((f) => registerPreviewFile(f));
}

export function onOpenFiles(cb: (paths: string[]) => void): () => void {
  if (!isTauri) return () => undefined;
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<string[]>("quire:open-files", (e) => cb(e.payload ?? [])).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export function onDragDropFiles(cb: (paths: string[]) => void): () => void {
  if (!isTauri) return () => undefined;
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void getCurrentWebview()
    .onDragDropEvent((e) => {
      if (e.payload.type === "drop" && e.payload.paths.length > 0) cb(e.payload.paths);
    })
    .then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
