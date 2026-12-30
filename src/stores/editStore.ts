import { useSyncExternalStore } from "react";
import type { AdapterRuntime, DocumentHandle } from "../viewers/adapter";
import { ipcM2 } from "../services/ipcM2";
import { isTauri, pickSavePath } from "../services/system";
import { toast } from "./notificationStore";
import { savedToast } from "../lib/savePaneToast";
import { m2ErrorCode, type FileChangedEventM2 } from "../services/contractM2";
import { isCompanionNotePath } from "../lib/recent";

export type EditSaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict" | "readonly";
export type EditViewMode = "wysiwyg" | "split" | "source";

export interface TabEditState {
  tabId: string;
  loaded: boolean;
  loading: boolean;
  editing: boolean;
  docKey: string;
  text: string;
  originalText: string;
  encoding: string;
  bom: boolean;
  newline: string;
  baseFingerprint: string;
  readOnly: boolean;
  dirty: boolean;
  saveState: EditSaveState;
  error: string | null;
  conflictDiskFingerprint: string | null;
  externalFingerprint: string | null;
  viewMode: EditViewMode;
  /** True only after the user explicitly clicks a view-mode segment; companion notes use single-column default otherwise. */
  viewModeManual: boolean;
  anchorRatio: number;
  previewOnly: boolean;
  /** External editors (XLSX / PDF page ops) mirror their counters here for shared UI. */
  changedCellCount: number;
  externalKind: "xlsx" | "pdfPageOps" | null;
}

export type GuardKind = "text" | "xlsx" | "pdfPageOps";
export type CloseGuardMode = "tab" | "window";

export interface ExternalDirtyHandler {
  kind: "xlsx" | "pdfPageOps";
  isDirty(): boolean;
  save(): Promise<boolean>;
  discard(): void;
  dispose?(): void;
  onExternalChange?(ev: FileChangedEventM2): void;
}

export interface PendingClose {
  tabId: string;
  tabName: string;
  kind: GuardKind;
  mode: CloseGuardMode;
  resolve: (choice: "save" | "discard" | "cancel") => void;
}

interface EditGlobal {
  rev: number;
  autoSaveOriginal: boolean;
  pendingClose: PendingClose | null;
}

const states = new Map<string, TabEditState>();
const externalHandlers = new Map<string, ExternalDirtyHandler>();
const listeners = new Set<() => void>();
const draftTimers = new Map<string, { timer: number; lastWrite: number }>();
const autoTimers = new Map<string, number>();
let global: EditGlobal = { rev: 0, autoSaveOriginal: false, pendingClose: null };

function emit(): void {
  global = { ...global, rev: global.rev + 1 };
  listeners.forEach((fn) => {
    try { fn(); } catch { /* ignore */ }
  });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function ensure(tabId: string): TabEditState {
  let s = states.get(tabId);
  if (!s) {
    s = {
      tabId, loaded: false, loading: false, editing: false, docKey: "", text: "", originalText: "",
      encoding: "UTF-8", bom: false, newline: "lf", baseFingerprint: "", readOnly: false,
      dirty: false, saveState: "idle", error: null, conflictDiskFingerprint: null,
      externalFingerprint: null, viewMode: "split", viewModeManual: false, anchorRatio: 0, previewOnly: false,
      changedCellCount: 0, externalKind: null,
    };
    states.set(tabId, s);
  }
  return s;
}

function patch(tabId: string, p: Partial<TabEditState>): TabEditState {
  const next = { ...ensure(tabId), ...p };
  states.set(tabId, next);
  emit();
  return next;
}

export function getEditState(tabId: string): TabEditState {
  return ensure(tabId);
}

export function useEditState(tabId: string): TabEditState {
  return useSyncExternalStore(subscribe, () => ensure(tabId), () => ensure(tabId));
}

export function useEditGlobal(): EditGlobal {
  return useSyncExternalStore(subscribe, () => global, () => global);
}

export async function loadEditSettings(): Promise<void> {
  if (!isTauri) return;
  try {
    const s = await ipcM2.editSettingsGet();
    global = { ...global, autoSaveOriginal: s.autoSaveOriginal };
    emit();
  } catch { /* default off */ }
}

export function getAutoSaveOriginal(): boolean {
  return global.autoSaveOriginal;
}

export async function setAutoSaveOriginal(on: boolean): Promise<void> {
  if (!isTauri) return;
  try {
    const s = await ipcM2.editSettingsSet(on);
    global = { ...global, autoSaveOriginal: s.autoSaveOriginal };
    emit();
    toast(on ? "已开启自动保存到原件" : "已关闭自动保存到原件（仅本地草稿防丢）");
  } catch {
    toast("保存设置失败");
  }
}

/** 载入编辑数据：后端原文 + 本地草稿区恢复 + 开始监听外部变更。 */
export async function ensureEditLoaded(tabId: string, adapter: AdapterRuntime): Promise<void> {
  const cur = ensure(tabId);
  if (cur.loaded || cur.loading) return;
  patch(tabId, { loading: true, error: null });
  if (!isTauri) {
    const decoded = "getDecoded" in adapter ? (adapter as { getDecoded(): { text: string; encoding: string } | null }).getDecoded() : null;
    const text = decoded?.text ?? "";
    patch(tabId, {
      loaded: true, loading: false, previewOnly: true, docKey: `preview:${tabId}`,
      text, originalText: text, encoding: decoded?.encoding ?? "UTF-8", baseFingerprint: "preview",
    });
    return;
  }
  const h: DocumentHandle = adapter.handle;
  try {
    const info = await ipcM2.readTextForEdit(h.docId, h.rev);
    let text = info.text;
    let dirty = false;
    try {
      const draft = await ipcM2.draftGet(info.docKey);
      if (draft && draft.content !== info.text) {
        text = draft.content;
        dirty = true;
        toast("已从本地草稿区恢复未保存的修改");
      }
    } catch { /* 草稿读取失败不阻塞打开 */ }
    patch(tabId, {
      loaded: true, loading: false, previewOnly: false, docKey: info.docKey, text,
      originalText: info.text, encoding: info.encoding, bom: info.bom, newline: info.newline,
      baseFingerprint: info.fingerprint, readOnly: info.readOnly, dirty,
      saveState: info.readOnly ? "readonly" : dirty ? "dirty" : "idle",
    });
    void ipcM2.watchDocument(h.docId, h.rev).catch(() => undefined);
  } catch (e) {
    patch(tabId, { loading: false, error: m2ErrorCode(e) ?? String(e), saveState: "error" });
  }
}

export async function setEditing(tabId: string, on: boolean, adapter: AdapterRuntime): Promise<void> {
  if (on) {
    await ensureEditLoaded(tabId, adapter);
    // 记录当前阅读滚动比例，切换后还原（锚点偏差尽量小）
    const scroller = document.querySelector<HTMLElement>(`.canvas-host[data-tab-id="${CSS.escape(tabId)}"] .flow-scroll`);
    const ratio = scroller ? scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight) : 0;
    const cur = ensure(tabId);
    const companionSource = isCompanionNotePath(adapter.handle.path) && !cur.viewModeManual;
    patch(tabId, {
      editing: true,
      anchorRatio: ratio,
      ...(companionSource ? { viewMode: "source" as const } : {}),
    });
  } else {
    patch(tabId, { editing: false });
  }
}

function scheduleDraft(tabId: string): void {
  const s = ensure(tabId);
  if (!isTauri || !s.docKey || s.previewOnly) return;
  const now = Date.now();
  const prev = draftTimers.get(tabId);
  if (prev) window.clearTimeout(prev.timer);
  const last = prev?.lastWrite ?? 0;
  // 停止输入 1.5s 写一次；持续输入时最多每 5s 一次
  const delay = now - last >= 5000 ? 0 : 1500;
  const timer = window.setTimeout(() => {
    draftTimers.delete(tabId);
    const st = ensure(tabId);
    if (!st.docKey) return;
    draftTimers.set(tabId, { timer: 0, lastWrite: Date.now() });
    void ipcM2.draftPut(st.docKey, st.text, st.baseFingerprint).catch(() => undefined);
  }, delay);
  draftTimers.set(tabId, { timer, lastWrite: last });
}

export function setEditViewMode(tabId: string, mode: EditViewMode, manual = true): void {
  patch(tabId, manual ? { viewMode: mode, viewModeManual: true } : { viewMode: mode, viewModeManual: false });
}

export function updateEditText(tabId: string, text: string): void {
  const s = ensure(tabId);
  const dirty = text !== s.originalText;
  patch(tabId, {
    text, dirty, saveState: s.readOnly ? "readonly" : dirty ? "dirty" : "idle",
    error: dirty ? s.error : null,
  });
  if (dirty) scheduleDraft(tabId);
  if (global.autoSaveOriginal && dirty && !s.readOnly && isTauri) {
    const t = autoTimers.get(tabId);
    if (t) window.clearTimeout(t);
    autoTimers.set(tabId, window.setTimeout(() => {
      autoTimers.delete(tabId);
      void saveTab(tabId, "normal");
    }, 2000));
  }
}

export async function draftPutNow(tabId: string): Promise<void> {
  const s = ensure(tabId);
  if (!isTauri || !s.docKey || s.previewOnly || !s.dirty) return;
  try { await ipcM2.draftPut(s.docKey, s.text, s.baseFingerprint); } catch { /* ignore */ }
}

export async function saveTab(tabId: string, mode: "normal" | "overwriteAfterConflict" = "normal"): Promise<boolean> {
  const s = ensure(tabId);
  if (!isTauri || s.previewOnly) {
    toast("浏览器预览模式不会写入原文件");
    return false;
  }
  if (s.readOnly) {
    patch(tabId, { saveState: "readonly", error: "只读锁定，无法写回原件" });
    return false;
  }
  const adapter = currentAdapter(tabId);
  if (!adapter && !s.docKey) return false;
  const docId = adapter?.handle.docId ?? 0;
  const rev = adapter?.handle.rev ?? 0;
  if (!adapter) return false;
  patch(tabId, { saveState: "saving", error: null });
  try {
    const res = await ipcM2.saveTextDocument(docId, rev, s.text, s.baseFingerprint, { encoding: s.encoding, newline: s.newline, mode });
    patch(tabId, {
      baseFingerprint: res.fingerprint, originalText: s.text, dirty: false, saveState: "saved",
      conflictDiskFingerprint: null, externalFingerprint: null, error: null,
    });
    toast(savedToast(tabId, adapter.handle.path.split(/[\\/]/).pop()));
    window.setTimeout(() => {
      const cur = states.get(tabId);
      if (cur && cur.saveState === "saved" && !cur.dirty) patch(tabId, { saveState: "idle" });
    }, 1800);
    return true;
  } catch (e) {
    const code = m2ErrorCode(e);
    const msg = errMsg(e);
    if (code === "CONFLICT") {
      const disk = conflictFingerprint(e);
      patch(tabId, { saveState: "conflict", conflictDiskFingerprint: disk, error: msg });
      return false;
    }
    patch(tabId, { saveState: code === "READ_ONLY" ? "readonly" : "error", error: msg });
    return false;
  }
}

function errMsg(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return typeof e === "string" ? e : "保存失败，请重试";
}

function conflictFingerprint(e: unknown): string {
  if (e && typeof e === "object" && "details" in e) {
    const d = (e as { details?: { diskFingerprint?: unknown } }).details;
    if (d && typeof d.diskFingerprint === "string") return d.diskFingerprint;
  }
  return "";
}

function currentAdapter(tabId: string): AdapterRuntime | null {
  const ws = requireWorkspace();
  if (!ws) return null;
  return ws.getTabRecord(tabId)?.adapter ?? null;
}

type WorkspaceProvider = { getTabRecord(id: string): { adapter: AdapterRuntime | null } | null };
let wsProvider: (() => WorkspaceProvider | null) | null = null;
export function bindWorkspaceProvider(fn: () => WorkspaceProvider | null): void { wsProvider = fn; }
function requireWorkspace(): WorkspaceProvider | null { return wsProvider ? wsProvider() : null; }

export async function saveTabAsCopy(tabId: string): Promise<boolean> {
  const s = ensure(tabId);
  const adapter = currentAdapter(tabId);
  if (!adapter) return false;
  if (!isTauri || s.previewOnly) { toast("浏览器预览模式不支持另存为"); return false; }
  const ext = adapter.kind === "markdown" ? ["md", "markdown"] : ["txt", "log", "text"];
  const name = adapter.handle.path.split(/[\\/]/).pop() ?? "未命名";
  const stem = name.replace(/\.[^.]+$/, "");
  const target = await pickSavePath(`${stem}-副本.${adapter.kind === "markdown" ? "md" : "txt"}`, [{ name: adapter.kind === "markdown" ? "Markdown" : "纯文本", extensions: ext }]);
  if (!target) return false;
  try {
    let overwrite = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await ipcM2.saveTextDocumentAs(adapter.handle.docId, adapter.handle.rev, target, s.text, { encoding: s.encoding, newline: s.newline, overwriteExisting: overwrite });
        toast("已另存为副本，原文件保持不变");
        return true;
      } catch (e) {
        if (m2ErrorCode(e) === "TARGET_EXISTS" && !overwrite) {
          const ok = window.confirm("目标文件已存在，是否覆盖？");
          if (!ok) return false;
          overwrite = true;
          continue;
        }
        throw e;
      }
    }
    return false;
  } catch (e) {
    toast(`另存为失败：${errMsg(e)}`);
    return false;
  }
}

export async function loadExternalVersion(tabId: string): Promise<void> {
  const s = ensure(tabId);
  const adapter = currentAdapter(tabId);
  if (!isTauri || !adapter || s.previewOnly) return;
  if (s.dirty && !window.confirm("载入外部版本会丢弃本地未保存的修改，是否继续？")) return;
  try {
    await ipcM2.draftDelete(s.docKey).catch(() => undefined);
    const info = await ipcM2.readTextForEdit(adapter.handle.docId, adapter.handle.rev);
    patch(tabId, {
      text: info.text, originalText: info.text, baseFingerprint: info.fingerprint,
      encoding: info.encoding, bom: info.bom, newline: info.newline, readOnly: info.readOnly,
      dirty: false, saveState: info.readOnly ? "readonly" : "idle", externalFingerprint: null,
      conflictDiskFingerprint: null, error: null,
    });
    toast("已载入磁盘上的外部版本");
  } catch (e) {
    toast(`载入外部版本失败：${errMsg(e)}`);
  }
}

export function discardChanges(tabId: string): void {
  const s = ensure(tabId);
  const t = draftTimers.get(tabId);
  if (t) window.clearTimeout(t.timer);
  draftTimers.delete(tabId);
  if (isTauri && s.docKey && !s.previewOnly) void ipcM2.draftDelete(s.docKey).catch(() => undefined);
  patch(tabId, { text: s.originalText, dirty: false, saveState: s.readOnly ? "readonly" : "idle", error: null, externalFingerprint: null, conflictDiskFingerprint: null });
}

export function onFileChangedEvent(ev: FileChangedEventM2): void {
  for (const s of states.values()) {
    const adapter = currentAdapter(s.tabId);
    if (!adapter || adapter.handle.docId !== ev.docId || adapter.handle.rev !== 0) continue;
    if (ev.selfWrite) continue;
    if (ev.fingerprint === s.baseFingerprint) continue;
    patch(s.tabId, { externalFingerprint: ev.fingerprint, saveState: s.dirty ? "conflict" : s.saveState, conflictDiskFingerprint: ev.fingerprint });
  }
  for (const [tabId, handler] of externalHandlers) {
    if (ev.selfWrite) continue;
    const adapter = currentAdapter(tabId);
    if (!adapter || adapter.handle.docId !== ev.docId) continue;
    try { handler.onExternalChange?.(ev); } catch { /* ignore */ }
  }
}

export function patchExternalEdit(tabId: string, p: Partial<TabEditState>): TabEditState {
  return patch(tabId, p);
}

/** Notify shared dirty consumers (tab dots, close guard) after an external model changes. */
export function notifyExternalDirty(): void {
  emit();
}

export function registerDirtyHandler(tabId: string, handler: ExternalDirtyHandler): void {
  externalHandlers.set(tabId, handler);
  emit();
}

export function unregisterDirtyHandler(tabId: string, handler?: ExternalDirtyHandler): void {
  if (handler && externalHandlers.get(tabId) !== handler) return;
  externalHandlers.delete(tabId);
  emit();
}

export function isTabDirty(tabId: string): boolean {
  const h = externalHandlers.get(tabId);
  if (h) return h.isDirty();
  const s = states.get(tabId);
  return !!s?.dirty;
}

/** Close guard: reuse the shared UnsavedChangesDialog for text, XLSX and PDF page operations. */
export function requestCloseGuard(
  tabId: string,
  tabName: string,
  mode: CloseGuardMode = "tab",
): Promise<"save" | "discard" | "cancel"> {
  const handler = externalHandlers.get(tabId);
  const kind: GuardKind = handler?.kind ?? "text";
  const dirty = handler ? handler.isDirty() : ensure(tabId).dirty;
  if (!dirty) return Promise.resolve("discard");
  return new Promise((resolve) => {
    global = { ...global, pendingClose: { tabId, tabName, kind, mode, resolve } };
    emit();
  });
}

export async function saveGuardedPending(p: PendingClose): Promise<boolean> {
  if (p.kind === "text") return saveTab(p.tabId, "normal");
  const handler = externalHandlers.get(p.tabId);
  if (!handler) return false;
  try { return await handler.save(); } catch { return false; }
}

export function discardGuardedPending(p: PendingClose): void {
  if (p.kind === "text") { discardChanges(p.tabId); return; }
  externalHandlers.get(p.tabId)?.discard();
}

export function resolveCloseGuard(choice: "save" | "discard" | "cancel"): void {
  const p = global.pendingClose;
  global = { ...global, pendingClose: null };
  emit();
  p?.resolve(choice);
}

export async function cleanupEditTab(tabId: string): Promise<void> {
  const handler = externalHandlers.get(tabId);
  if (handler) {
    externalHandlers.delete(tabId);
    try { handler.dispose?.(); } catch { /* ignore */ }
  }
  const s = states.get(tabId);
  if (s) {
    const adapter = currentAdapter(tabId);
    if (adapter && isTauri && !s.previewOnly) {
      await ipcM2.unwatchDocument(adapter.handle.docId, adapter.handle.rev).catch(() => undefined);
    }
    const t = draftTimers.get(tabId);
    if (t) window.clearTimeout(t.timer);
    draftTimers.delete(tabId);
    const a = autoTimers.get(tabId);
    if (a) window.clearTimeout(a);
    autoTimers.delete(tabId);
    states.delete(tabId);
  }
  emit();
}

export function resetEditOnReopen(tabId: string): void {
  states.delete(tabId);
  const handler = externalHandlers.get(tabId);
  if (handler) {
    externalHandlers.delete(tabId);
    try { handler.dispose?.(); } catch { /* ignore */ }
  }
  emit();
}
