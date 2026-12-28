import { useSyncExternalStore } from "react";
import type { AdapterRuntime } from "../../adapter";
import { ipcM2 } from "../../../services/ipcM2";
import { ipc } from "../../../services/ipc";
import { pdfMetaOf } from "../../../services/contract";
import { isTauri, pickPdfFiles, pickSavePath } from "../../../services/system";
import { m2ErrorCode, type FileChangedEventM2, type PdfPageOpM2, type PdfPermissionsM2 } from "../../../services/contractM2";
import {
  baseFileName,
  defaultPdfAdjustedName,
  exportDoneMessage,
  pdfOpsWarningText,
} from "../../../services/exportNaming";
import { toast } from "../../../stores/notificationStore";
import {
  notifyExternalDirty,
  registerDirtyHandler,
  requestCloseGuard,
  unregisterDirtyHandler,
} from "../../../stores/editStore";

export interface PageEntry {
  key: string;
  src: "orig" | "inserted";
  origPage?: number;
  sourcePath?: string;
  sourceIndex?: number;
  fileLabel?: string;
  /** Cumulative clockwise delta from the source page orientation. */
  rotation: 0 | 90 | 180 | 270;
}

export interface PageOpsState {
  active: boolean;
  loading: boolean;
  error: string | null;
  permStatus: "idle" | "loading" | "ready" | "error";
  perm: PdfPermissionsM2 | null;
  permError: string | null;
  baseCount: number;
  entries: PageEntry[];
  history: PageEntry[][];
  index: number;
  selected: string[];
  anchorKey: string | null;
  focusKey: string | null;
  thumbSize: number;
  saving: boolean;
  saveError: string | null;
  notice: string | null;
}

const EMPTY: PageOpsState = {
  active: false, loading: false, error: null, permStatus: "idle", perm: null, permError: null,
  baseCount: 0, entries: [], history: [[]], index: 0, selected: [], anchorKey: null, focusKey: null,
  thumbSize: 160, saving: false, saveError: null, notice: null,
};

const states = new Map<string, PageOpsState>();
const listeners = new Set<() => void>();
const adapters = new Map<string, AdapterRuntime>();
const permPromises = new Map<string, Promise<void>>();
let seq = 0;

function emit(): void { listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } }); }
function subscribe(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }
function get(tabId: string): PageOpsState { return states.get(tabId) ?? EMPTY; }
function set(tabId: string, p: Partial<PageOpsState>): PageOpsState {
  const next = { ...get(tabId), ...p };
  states.set(tabId, next);
  emit();
  return next;
}

export function usePageOps(tabId: string): PageOpsState {
  return useSyncExternalStore(subscribe, () => get(tabId), () => get(tabId));
}

export function pageOpsModified(tabId: string): boolean {
  const s = get(tabId);
  return s.active && s.index > 0;
}

export function pageOpsChangeCount(tabId: string): number {
  const s = get(tabId);
  return s.active ? s.index : 0;
}

function notifyDirty(tabId: string, prev: boolean): void {
  if (prev !== pageOpsModified(tabId)) notifyExternalDirty();
}

function errorText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message?: unknown }).message);
  return typeof e === "string" ? e : "操作失败";
}

function warnText(warnings: string[]): string | null {
  if (!warnings.length) return null;
  return [...new Set(warnings.map(pdfOpsWarningText))].join("；");
}

/** Lazily fetch backend permissions (encrypted → entry disabled; signed → save-as only). */
export function ensurePageOpsPermissions(tabId: string, adapter: AdapterRuntime): Promise<void> {
  const cur = get(tabId);
  if (cur.permStatus === "ready" || cur.permStatus === "error") return Promise.resolve();
  const existing = permPromises.get(tabId);
  if (existing) return existing;
  const p = (async () => {
    if (!isTauri || adapter.handle.docId < 0) {
      set(tabId, { permStatus: "ready", perm: { encrypted: false, signed: false, pageOpsAllowed: false, overwriteAllowed: false, reason: "preview" } });
      return;
    }
    set(tabId, { permStatus: "loading" });
    try {
      const perm = await ipcM2.pdfPermissions(adapter.handle.docId, adapter.handle.rev);
      set(tabId, { permStatus: "ready", perm, permError: null });
    } catch (e) {
      set(tabId, { permStatus: "error", perm: null, permError: errorText(e) });
    }
  })().finally(() => permPromises.delete(tabId));
  permPromises.set(tabId, p);
  return p;
}

export async function enterPageOps(tabId: string, adapter: AdapterRuntime): Promise<boolean> {
  await ensurePageOpsPermissions(tabId, adapter);
  const s = get(tabId);
  if (!s.perm || !s.perm.pageOpsAllowed) {
    if (s.perm?.reason === "preview") toast("浏览器预览模式不支持页面管理");
    else if (s.perm?.encrypted) toast("加密 PDF 不支持页面管理");
    else toast(s.permError ? `页面管理不可用：${s.permError}` : "页面管理不可用");
    return false;
  }
  if (s.active) return true;
  const count = adapter.location().pageCount ?? 0;
  if (count <= 0) { toast("PDF 页数尚未就绪，请稍后重试"); return false; }
  const entries: PageEntry[] = Array.from({ length: count }, (_, i) => ({
    key: `orig-${i}`, src: "orig", origPage: i, rotation: 0,
  }));
  adapters.set(tabId, adapter);
  const prevDirty = pageOpsModified(tabId);
  set(tabId, {
    active: true, loading: false, error: null, baseCount: count, entries, history: [entries], index: 0,
    selected: [], anchorKey: null, focusKey: null,
    saving: false, saveError: null,
    notice: s.perm.signed ? "页面调整会使数字签名失效，结果将保存为新文件" : null,
  });
  registerDirtyHandler(tabId, {
    kind: "pdfPageOps",
    isDirty: () => pageOpsModified(tabId),
    save: () => savePageOpsAs(tabId, adapter),
    discard: () => discardPageOps(tabId),
    dispose: () => exitPageOpsInternal(tabId),
  });
  notifyDirty(tabId, prevDirty);
  return true;
}

function exitPageOpsInternal(tabId: string): void {
  const s = states.get(tabId);
  if (!s) return;
  unregisterDirtyHandler(tabId);
  states.delete(tabId);
  adapters.delete(tabId);
  emit();
  notifyExternalDirty();
}

export function discardPageOps(tabId: string): void {
  const s = get(tabId);
  if (!s.active || !s.entries.length) return;
  const base = s.history[0] ?? s.entries;
  const prev = pageOpsModified(tabId);
  set(tabId, {
    entries: base, history: [base], index: 0, selected: [], anchorKey: null,
    focusKey: null, saveError: null,
  });
  notifyDirty(tabId, prev);
}

/** Exit page management; unsaved page edits go through the shared three-way guard. */
export async function requestExitPageOps(tabId: string, tabName?: string): Promise<void> {
  const s = get(tabId);
  if (!s.active) return;
  if (pageOpsModified(tabId)) {
    const adapter = adapters.get(tabId);
    const name = tabName || (adapter ? baseFileName(adapter.handle.path) : "文档");
    const choice = await requestCloseGuard(tabId, name, "tab");
    if (choice !== "discard") return;
    // saved or discarded; if saved, baseline was updated and it is safe to leave page management
  }
  exitPageOpsInternal(tabId);
}

function pushEntries(tabId: string, next: PageEntry[]): void {
  const s = get(tabId);
  const prevDirty = pageOpsModified(tabId);
  const hist = s.history.slice(0, s.index + 1);
  hist.push(next);
  const keys = new Set(next.map((e) => e.key));
  const selected = s.selected.filter((k) => keys.has(k));
  const focusKey = s.focusKey && keys.has(s.focusKey) ? s.focusKey : keyAtOrClamp(next, s.entries.findIndex((e) => e.key === s.focusKey));
  set(tabId, {
    entries: next, history: hist, index: hist.length - 1, selected, focusKey: focusKey ?? null,
    saveError: null,
  });
  notifyDirty(tabId, prevDirty);
}

function keyAtOrClamp(entries: PageEntry[], idx: number): string | null {
  if (!entries.length) return null;
  return entries[Math.min(Math.max(idx, 0), entries.length - 1)]?.key ?? null;
}

export function selectPage(tabId: string, key: string | null, opts?: { additive?: boolean; range?: boolean }): void {
  const s = get(tabId);
  if (!key) { set(tabId, { selected: [], anchorKey: null }); return; }
  const idx = s.entries.findIndex((e) => e.key === key);
  if (idx < 0) return;
  if (opts?.range && s.anchorKey) {
    const a = s.entries.findIndex((e) => e.key === s.anchorKey);
    if (a >= 0) {
      const [lo, hi] = a < idx ? [a, idx] : [idx, a];
      set(tabId, { selected: s.entries.slice(lo, hi + 1).map((e) => e.key), focusKey: key });
      return;
    }
  }
  if (opts?.additive) {
    const has = s.selected.includes(key);
    const selected = has ? s.selected.filter((k) => k !== key) : [...s.selected, key];
    set(tabId, { selected, anchorKey: key, focusKey: key });
    return;
  }
  set(tabId, { selected: [key], anchorKey: key, focusKey: key });
}

export function togglePageFocus(tabId: string): void {
  const s = get(tabId);
  if (!s.focusKey) return;
  selectPage(tabId, s.focusKey, { additive: true });
}

export function selectAllPages(tabId: string): void {
  const s = get(tabId);
  if (!s.entries.length) return;
  set(tabId, { selected: s.entries.map((e) => e.key), anchorKey: s.entries[0].key });
}

export function movePageFocus(tabId: string, delta: number): void {
  const s = get(tabId);
  if (!s.entries.length) return;
  const cur = Math.max(0, s.entries.findIndex((e) => e.key === s.focusKey));
  const next = s.entries[Math.min(s.entries.length - 1, Math.max(0, cur + delta))];
  if (!next) return;
  selectPage(tabId, next.key);
}

export function setThumbSize(tabId: string, width: number): void {
  set(tabId, { thumbSize: Math.min(240, Math.max(120, Math.round(width))) });
}

function targetsFor(tabId: string): string[] {
  const s = get(tabId);
  if (s.selected.length) return s.selected;
  return s.focusKey ? [s.focusKey] : s.entries[0] ? [s.entries[0].key] : [];
}

export function rotatePages(tabId: string, delta: 90 | 270): void {
  const s = get(tabId);
  const targets = new Set(targetsFor(tabId));
  if (!targets.size) return;
  pushEntries(tabId, s.entries.map((e) => (
    targets.has(e.key) ? { ...e, rotation: ((e.rotation + delta) % 360) as PageEntry["rotation"] } : e
  )));
}

export function deleteSelectedPages(tabId: string): boolean {
  const s = get(tabId);
  const targets = new Set(targetsFor(tabId));
  if (!targets.size) return false;
  if (targets.size >= s.entries.length) {
    toast("至少保留一页");
    return false;
  }
  pushEntries(tabId, s.entries.filter((e) => !targets.has(e.key)));
  return true;
}

export function reorderSelectedPages(tabId: string, draggedKey: string, insertBefore: number): void {
  const s = get(tabId);
  const keys = s.selected.includes(draggedKey) ? s.selected : [draggedKey];
  const moving = new Set(keys);
  const movingEntries = s.entries.filter((e) => moving.has(e.key));
  if (!movingEntries.length) return;
  const rest = s.entries.filter((e) => !moving.has(e.key));
  const before = s.entries.slice(0, Math.min(Math.max(insertBefore, 0), s.entries.length)).filter((e) => !moving.has(e.key)).length;
  const next = [...rest.slice(0, before), ...movingEntries, ...rest.slice(before)];
  if (next.every((e, i) => e.key === s.entries[i]?.key)) return;
  pushEntries(tabId, next);
}

export function undoPageOps(tabId: string): void {
  const s = get(tabId);
  if (!s.active || s.index <= 0) return;
  const prev = pageOpsModified(tabId);
  const idx = s.index - 1;
  const entries = s.history[idx] ?? s.entries;
  const keys = new Set(entries.map((e) => e.key));
  set(tabId, { entries, index: idx, selected: s.selected.filter((k) => keys.has(k)), focusKey: s.focusKey && keys.has(s.focusKey) ? s.focusKey : null });
  notifyDirty(tabId, prev);
}

export function redoPageOps(tabId: string): void {
  const s = get(tabId);
  if (!s.active || s.index >= s.history.length - 1) return;
  const prev = pageOpsModified(tabId);
  const idx = s.index + 1;
  const entries = s.history[idx] ?? s.entries;
  const keys = new Set(entries.map((e) => e.key));
  set(tabId, { entries, index: idx, selected: s.selected.filter((k) => keys.has(k)), focusKey: s.focusKey && keys.has(s.focusKey) ? s.focusKey : null });
  notifyDirty(tabId, prev);
}

async function inspectPdfPageCount(path: string): Promise<number> {
  if (!isTauri) throw new Error("preview");
  const tabId = `__pageops_probe_${Date.now()}_${++seq}`;
  const opened = await ipc.openDocument(path, tabId);
  try {
    const info = pdfMetaOf(opened.meta);
    return info?.pageCount ?? 0;
  } finally {
    await ipc.releaseDocument(opened.docId, opened.rev, tabId).catch(() => undefined);
  }
}

export async function mergePdfFiles(tabId: string): Promise<void> {
  const s = get(tabId);
  if (!s.active) return;
  const paths = await pickPdfFiles();
  if (!paths.length) return;
  const added: PageEntry[] = [];
  for (const path of paths) {
    try {
      const count = await inspectPdfPageCount(path);
      if (count <= 0) { toast(`无法读取 PDF：${baseFileName(path)}`); continue; }
      for (let i = 0; i < count; i += 1) {
        added.push({
          key: `ins-${Date.now()}-${++seq}-${i}`, src: "inserted", sourcePath: path,
          sourceIndex: i, fileLabel: baseFileName(path), rotation: 0,
        });
      }
    } catch (e) {
      toast(`无法合并 ${baseFileName(path)}：${errorText(e)}`);
    }
  }
  if (!added.length) return;
  const cur = get(tabId);
  const selIdx = cur.selected.map((k) => cur.entries.findIndex((e) => e.key === k)).filter((i) => i >= 0);
  const insertAt = selIdx.length ? Math.max(...selIdx) + 1 : cur.entries.length;
  const next = [...cur.entries.slice(0, insertAt), ...added, ...cur.entries.slice(insertAt)];
  pushEntries(tabId, next);
  const newKeys = added.map((a) => a.key);
  set(tabId, { selected: newKeys, focusKey: newKeys[0] ?? cur.focusKey, anchorKey: newKeys[0] ?? cur.anchorKey });
}

/** Build a complete backend operation list (Insert → Reorder → Delete → Rotate) for desired entries. */
export function buildPageOps(baseCount: number, desired: PageEntry[]): PdfPageOpM2[] {
  const ops: PdfPageOpM2[] = [];
  // 1) Inserted pages are appended at the end in desired order (chunked per source file).
  const labelByKey = new Map<string, string>();
  const sim: string[] = Array.from({ length: baseCount }, (_, i) => `o:${i}`);
  const inserted = desired.filter((e) => e.src === "inserted");
  for (let i = 0; i < inserted.length;) {
    const first = inserted[i];
    const sourcePath = first.sourcePath ?? "";
    const pages: number[] = [first.sourceIndex ?? 0];
    let j = i + 1;
    while (j < inserted.length && inserted[j].sourcePath === sourcePath && (inserted[j].sourceIndex ?? 0) === (pages[pages.length - 1] + 1)) {
      pages.push(inserted[j].sourceIndex ?? 0);
      j += 1;
    }
    const at = sim.length;
    for (const p of pages) {
      const label = `i:${ops.length}:${p}`;
      sim.push(label);
    }
    // Assign labels to these inserted entries in order.
    for (let k = i; k < j; k += 1) {
      labelByKey.set(inserted[k].key, `i:${ops.length}:${pages[k - i]}`);
    }
    ops.push({ type: "insert", at, sourcePath, sourcePages: pages });
    i = j;
  }
  const desiredLabels = desired.map((e) => (e.src === "orig" ? `o:${e.origPage ?? 0}` : labelByKey.get(e.key) ?? ""));
  const desiredSet = new Set(desiredLabels);
  const remaining = sim.filter((l) => !desiredSet.has(l));
  const fullOrder = [...desiredLabels, ...remaining];
  const simIdx = new Map(sim.map((l, i) => [l, i]));
  const order = fullOrder.map((l) => simIdx.get(l) ?? 0);
  if (order.some((v, i) => v !== i)) ops.push({ type: "reorder", order });
  if (remaining.length > 0) {
    const pages = remaining.map((_, i) => desiredLabels.length + i);
    ops.push({ type: "delete", pages });
  }
  const byDelta = new Map<number, number[]>();
  desired.forEach((e, idx) => {
    const delta = ((e.rotation % 360) + 360) % 360;
    if (!delta) return;
    const arr = byDelta.get(delta) ?? [];
    arr.push(idx);
    byDelta.set(delta, arr);
  });
  for (const [delta, pages] of byDelta) ops.push({ type: "rotate", pages, delta });
  return ops;
}

async function exportToTarget(
  docId: number, rev: number, ops: PdfPageOpM2[], target: string,
): Promise<{ targetPath: string; warnings: string[] } | null> {
  let overwrite = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await ipcM2.pdfPageOpsExport(docId, rev, ops, target, overwrite);
      return { targetPath: res.targetPath, warnings: res.warnings };
    } catch (e) {
      if (m2ErrorCode(e) === "TARGET_EXISTS" && !overwrite) {
        if (!window.confirm("目标文件已存在，是否覆盖？")) return null;
        overwrite = true;
        continue;
      }
      throw e;
    }
  }
  return null;
}

/** Default primary action: save the page operation list as a new PDF (original untouched). */
export async function savePageOpsAs(tabId: string, adapter?: AdapterRuntime): Promise<boolean> {
  const s = get(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.active || !ad) return false;
  const ops = buildPageOps(s.baseCount, s.entries);
  if (!ops.length) { toast("没有需要保存的页面修改"); return false; }
  const target = await pickSavePath(defaultPdfAdjustedName(ad.handle.path), [{ name: "PDF", extensions: ["pdf"] }]);
  if (!target) return false;
  set(tabId, { saving: true, saveError: null });
  try {
    const res = await exportToTarget(ad.handle.docId, ad.handle.rev, ops, target);
    if (!res) { set(tabId, { saving: false }); return false; }
    const w = warnText(res.warnings);
    const prev = pageOpsModified(tabId);
    const cur = get(tabId);
    set(tabId, {
      saving: false, saveError: null, history: [cur.entries], index: 0,
      notice: w ? `已另存为新 PDF；${w}` : cur.notice,
    });
    toast(exportDoneMessage("已另存为新 PDF", res.targetPath));
    if (w) toast(w);
    notifyDirty(tabId, prev);
    return true;
  } catch (e) {
    const msg = errorText(e);
    set(tabId, { saving: false, saveError: msg });
    toast(`导出失败，原文件未修改：${msg}`);
    return false;
  }
}

export async function overwritePageOps(tabId: string, adapter?: AdapterRuntime): Promise<boolean> {
  const s = get(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.active || !ad) return false;
  if (!s.perm?.overwriteAllowed || s.perm?.signed || s.perm?.encrypted) {
    toast("当前 PDF 不允许覆盖原件，请另存为新 PDF");
    return false;
  }
  const ops = buildPageOps(s.baseCount, s.entries);
  if (!ops.length) { toast("没有需要保存的页面修改"); return false; }
  set(tabId, { saving: true, saveError: null });
  try {
    const identity = await ipcM2.documentResolve(ad.handle.docId, ad.handle.rev);
    const res = await ipcM2.pdfPageOpsOverwrite(ad.handle.docId, ad.handle.rev, ops, identity.fingerprint);
    const w = warnText(res.warnings);
    toast(exportDoneMessage("已覆盖原文件（已保留备份）", res.targetPath));
    if (w) toast(w);
    set(tabId, { saving: false, saveError: null, history: [get(tabId).entries], index: 0, active: false });
    exitPageOpsInternal(tabId);
    const { reopenTab } = await import("../../../stores/workspaceStore");
    await reopenTab(tabId);
    return true;
  } catch (e) {
    const code = m2ErrorCode(e);
    const msg = code === "CONFLICT" ? "原文件已在外部修改，覆盖已取消，请另存为新 PDF" : errorText(e);
    set(tabId, { saving: false, saveError: msg });
    toast(`覆盖失败：${msg}`);
    return false;
  }
}

export async function exportSelectedPages(
  tabId: string,
  adapter: AdapterRuntime | undefined,
  keys: string[],
): Promise<boolean> {
  const s = get(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.active || !ad) return false;
  const setKeys = new Set(keys);
  const desired = s.entries.filter((e) => setKeys.has(e.key));
  if (!desired.length) { toast("请选择要拆分的页面"); return false; }
  const ops = buildPageOps(s.baseCount, desired);
  const target = await pickSavePath(defaultPdfAdjustedName(ad.handle.path), [{ name: "PDF", extensions: ["pdf"] }]);
  if (!target) return false;
  try {
    const res = await exportToTarget(ad.handle.docId, ad.handle.rev, ops, target);
    if (!res) return false;
    const w = warnText(res.warnings);
    toast(exportDoneMessage("已拆分导出", res.targetPath));
    if (w) toast(w);
    return true;
  } catch (e) {
    toast(`导出失败，原文件未修改：${errorText(e)}`);
    return false;
  }
}

/** Parse user range like "1-3, 8" against current logical page count → 0-based keys. */
export function parsePageRangeKeys(entries: PageEntry[], input: string): string[] {
  const out: string[] = [];
  const seen = new Set<number>();
  for (const part of input.split(/[,，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:[-–—~](\d+))?$/);
    if (!m) continue;
    const a = parseInt(m[1], 10);
    const b = m[2] ? parseInt(m[2], 10) : a;
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    for (let p = lo; p <= hi; p += 1) {
      if (p >= 1 && p <= entries.length && !seen.has(p - 1)) {
        seen.add(p - 1);
        out.push(entries[p - 1].key);
      }
    }
  }
  return out;
}

/** Reset a tab's page-ops state when external file changes arrive (keep guard conservative). */
export function handlePageOpsExternalChange(tabId: string, ev: FileChangedEventM2): void {
  const s = get(tabId);
  if (!s.active || ev.selfWrite) return;
  // Page ops keep the original snapshot; overwrite uses the resolved identity fingerprint and
  // backend CONFLICT guard, so no destructive action is taken here.
}

// Keep registered handler notification for external file events on active page ops tabs.
export function registerPageOpsExternalHook(tabId: string, adapter: AdapterRuntime): void {
  adapters.set(tabId, adapter);
}