import { useSyncExternalStore } from "react";
import type { AdapterRuntime } from "../adapter";
import type { OfficeXlsxViewer } from "./useOfficeDocument";
import { ipcM2 } from "../../services/ipcM2";
import { isTauri, pickSavePath } from "../../services/system";
import {
  m2ErrorCode,
  type FileChangedEventM2,
  type XlsxCellM2,
  type XlsxEditSessionM2,
  type XlsxPatchM2,
} from "../../services/contractM2";
import { defaultXlsxEditedName, exportDoneMessage } from "../../services/exportNaming";
import { toast } from "../../stores/notificationStore";
import { savedToast } from "../../lib/savePaneToast";
import {
  notifyExternalDirty,
  patchExternalEdit,
  registerDirtyHandler,
  unregisterDirtyHandler,
  type EditSaveState,
} from "../../stores/editStore";
import { normalizeCellAddress } from "../../lib/officePosition";
import { adoptRecalcSession, noteRecalcSummary, subscribeRecalcResult } from "./xlsxRecalcStore";
import { insertReferenceInFormulaDraft, moveReferenceInFormulaDraft, normalizeRange, type ArrowKey, type CellRange } from "./xlsxFormulaRefs";

export interface XlsxUndoEntry {
  sheetIndex: number;
  address: string;
  before: XlsxCellM2;
  after: XlsxCellM2;
}

export interface XlsxTabState {
  session: XlsxEditSessionM2 | null;
  docKey: string;
  loading: boolean;
  errorMsg: string | null;
  editing: boolean;
  activeSheet: number;
  sheetCells: Record<number, string>;
  activeCell: string;
  cell: XlsxCellM2 | null;
  cellLoading: boolean;
  draft: string;
  editingCell: boolean;
  editFocus: "cell" | "bar" | null;
  /** Caret position inside `draft` for formula reference insertion/arrow-key movement. */
  formulaCaret: number;
  changedCells: Record<string, XlsxCellM2>;
  baselineCells: Record<string, XlsxCellM2>;
  /** Cells whose displayed value must override the canvas (edited and/or recalculated); survives save so the UI does not revert. */
  overrideCells: Record<string, XlsxCellM2>;
  undo: XlsxUndoEntry[];
  redo: XlsxUndoEntry[];
  dirty: boolean;
  changedCount: number;
  saveState: EditSaveState;
  error: string | null;
  conflictDiskFingerprint: string | null;
  warnings: string[];
  overwriteRecommended: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  fingerprint: string;
  saving: boolean;
}

const EMPTY: XlsxTabState = {
  session: null, docKey: "", loading: false, errorMsg: null, editing: false,
  activeSheet: 0, sheetCells: {}, activeCell: "A1", cell: null, cellLoading: false,
  draft: "", editingCell: false, editFocus: null, formulaCaret: 0,
  changedCells: {}, baselineCells: {}, overrideCells: {}, undo: [], redo: [],
  dirty: false, changedCount: 0, saveState: "idle", error: null, conflictDiskFingerprint: null,
  warnings: [], overwriteRecommended: true, readOnly: false, readOnlyReason: null,
  fingerprint: "", saving: false,
};

const states = new Map<string, XlsxTabState>();
const listeners = new Set<() => void>();
const viewers = new Map<string, OfficeXlsxViewer | null>();
const adapters = new Map<string, AdapterRuntime>();
const unsubs = new Map<string, () => void>();
const draftTimers = new Map<string, number>();
const readSeq = new Map<string, number>();
const savedTimers = new Map<string, number>();
const conflictToasted = new Set<string>();
const recalcSubs = new Map<string, () => void>();

function emit(): void { listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } }); }
function subscribe(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }
export function getXlsxState(tabId: string): XlsxTabState { return states.get(tabId) ?? EMPTY; }
export function useXlsxModel(tabId: string): XlsxTabState {
  return useSyncExternalStore(subscribe, () => getXlsxState(tabId), () => getXlsxState(tabId));
}
function set(tabId: string, p: Partial<XlsxTabState>): XlsxTabState {
  const next = { ...getXlsxState(tabId), ...p };
  states.set(tabId, next);
  emit();
  return next;
}

export function setXlsxViewer(tabId: string, viewer: OfficeXlsxViewer | null): void {
  if (viewer) viewers.set(tabId, viewer); else viewers.delete(tabId);
  const s = getXlsxState(tabId);
  if (viewer && s.editing) {
    try { viewer.setSelectionColor("rgba(0,0,0,0)"); viewer.setSelection?.(s.activeCell); } catch { /* ignore */ }
  }
}

function keyOf(sheetIndex: number, address: string): string { return `${sheetIndex}:${address.toUpperCase()}`; }
function splitKey(key: string): { sheetIndex: number; address: string } {
  const i = key.indexOf(":");
  return { sheetIndex: Number(key.slice(0, i)), address: key.slice(i + 1) };
}
function colLetters(col0: number): string {
  let n = col0 + 1;
  let out = "";
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}
export function addressFromRowCol(row1: number, col1: number): string {
  return `${colLetters(Math.max(0, col1 - 1))}${Math.max(1, row1)}`;
}
export function parseCellAddress(address: string): { row: number; col: number } | null {
  const m = address.toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = parseInt(m[2], 10);
  if (!Number.isFinite(row) || row < 1 || col < 1) return null;
  return { row, col };
}
export function cellInputText(cell: XlsxCellM2 | null | undefined): string {
  if (!cell) return "";
  if (cell.formula) return `=${cell.formula}`;
  if (cell.valueType === "empty") return "";
  if (cell.valueType === "bool") return cell.value ? "TRUE" : "FALSE";
  if (cell.value !== null && cell.value !== undefined) return String(cell.value);
  return cell.display ?? "";
}
function cellSignature(cell: XlsxCellM2): string {
  if (cell.formula) return `f:${cell.formula}`;
  if (cell.valueType === "empty") return "empty";
  const v = cell.value !== null && cell.value !== undefined ? String(cell.value) : cell.display ?? "";
  return `${cell.valueType}:${v}`;
}
export function cellPatchFromDraft(sheetIndex: number, address: string, draft: string): XlsxPatchM2 {
  if (draft === "") return { kind: "clear", sheetIndex, address };
  if (draft.startsWith("=") && draft.length > 1) return { kind: "formula", sheetIndex, address, value: draft.slice(1) };
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(draft.trim())) return { kind: "number", sheetIndex, address, value: Number(draft.trim()) };
  if (/^true$/i.test(draft.trim())) return { kind: "bool", sheetIndex, address, value: true };
  if (/^false$/i.test(draft.trim())) return { kind: "bool", sheetIndex, address, value: false };
  return { kind: "string", sheetIndex, address, value: draft };
}
export function cellToPatch(sheetIndex: number, address: string, cell: XlsxCellM2): XlsxPatchM2 {
  if (cell.formula) return { kind: "formula", sheetIndex, address, value: cell.formula };
  if (cell.valueType === "empty") return { kind: "clear", sheetIndex, address };
  if (cell.valueType === "number" && typeof cell.value === "number") return { kind: "number", sheetIndex, address, value: cell.value };
  if (cell.valueType === "bool" && typeof cell.value === "boolean") return { kind: "bool", sheetIndex, address, value: cell.value };
  return { kind: "string", sheetIndex, address, value: cell.value != null ? String(cell.value) : cell.display ?? "" };
}

function errText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message?: unknown }).message);
  return typeof e === "string" ? e : "操作失败";
}

function computeReadOnly(sess: XlsxEditSessionM2): { readOnly: boolean; reason: string | null } {
  if (!sess.editable) return { readOnly: true, reason: "此工作簿暂不支持编辑，已设为只读锁定。" };
  if (sess.readOnlyReason === "attribute" || sess.readOnlyReason === "permission") return { readOnly: true, reason: "文件为只读，已设为只读锁定。" };
  if (sess.readOnlyReason) return { readOnly: true, reason: `只读锁定：${sess.readOnlyReason}` };
  if (sess.warnings.length > 0) return { readOnly: true, reason: "此工作簿包含暂不支持完整保留的内容（宏/透视表/图表/嵌入对象），已设为只读锁定。" };
  return { readOnly: false, reason: null };
}

function syncExternal(tabId: string): void {
  const s = getXlsxState(tabId);
  const state: EditSaveState = s.readOnly
    ? "readonly"
    : s.saving
      ? "saving"
      : s.saveState === "conflict"
        ? "conflict"
        : s.saveState === "error"
          ? "error"
          : s.saveState === "saved" && !s.dirty
            ? "saved"
            : s.dirty ? "dirty" : "idle";
  patchExternalEdit(tabId, {
    editing: s.editing,
    dirty: s.dirty,
    changedCellCount: s.changedCount,
    saveState: state,
    error: s.error,
    conflictDiskFingerprint: s.conflictDiskFingerprint,
    externalKind: "xlsx",
  });
  emit();
}

function scheduleDraft(tabId: string): void {
  const s = getXlsxState(tabId);
  const old = draftTimers.get(tabId);
  if (old) window.clearTimeout(old);
  if (!isTauri || !s.docKey || !s.session) return;
  if (!s.dirty || s.changedCount === 0) {
    void ipcM2.draftDelete(s.docKey).catch(() => undefined);
    return;
  }
  const timer = window.setTimeout(() => {
    draftTimers.delete(tabId);
    const cur = getXlsxState(tabId);
    if (!cur.session || !cur.docKey || !cur.dirty) return;
    const patches = Object.entries(cur.changedCells).map(([key, cell]) => {
      const { sheetIndex, address } = splitKey(key);
      return cellToPatch(sheetIndex, address, cell);
    });
    const payload = JSON.stringify({ kind: "quire-xlsx-edit-v1", patches });
    void ipcM2.draftPut(cur.docKey, payload, cur.fingerprint).catch(() => undefined);
  }, 1200);
  draftTimers.set(tabId, timer);
}

function recomputeChanged(tabId: string, key: string, cell: XlsxCellM2 | null): void {
  const s = getXlsxState(tabId);
  const changed = { ...s.changedCells };
  const base = s.baselineCells[key];
  if (!base || !cell || cellSignature(base) === cellSignature(cell)) delete changed[key];
  else changed[key] = cell;
  const count = Object.keys(changed).length;
  set(tabId, {
    changedCells: changed,
    changedCount: count,
    dirty: count > 0,
    saveState: s.saveState === "error" && count === 0 ? "idle" : count > 0 ? (s.saveState === "conflict" ? "conflict" : "dirty") : s.saveState === "saved" ? "saved" : "idle",
    error: count > 0 ? s.error : null,
  });
}

async function fetchCell(tabId: string): Promise<XlsxCellM2 | null> {
  const s = getXlsxState(tabId);
  if (!s.session || s.readOnly) {
    if (!s.session) return null;
  }
  const seq = (readSeq.get(tabId) ?? 0) + 1;
  readSeq.set(tabId, seq);
  const { activeSheet, activeCell, session } = s;
  if (!session) return null;
  set(tabId, { cellLoading: true });
  try {
    const cell = await ipcM2.xlsxCellGet(session.sessionId, activeSheet, activeCell);
    const cur = getXlsxState(tabId);
    if (readSeq.get(tabId) === seq && cur.activeSheet === activeSheet && cur.activeCell === activeCell) {
      set(tabId, { cell, cellLoading: false });
      return cell;
    }
    return cell;
  } catch {
    if (readSeq.get(tabId) === seq) set(tabId, { cell: null, cellLoading: false });
    return null;
  }
}

function syncViewerSelection(tabId: string, scroll = false): void {
  const s = getXlsxState(tabId);
  const v = viewers.get(tabId);
  if (!v) return;
  try {
    v.setSelectionColor("rgba(0,0,0,0)");
    v.setSelection?.(s.activeCell);
    if (scroll) void v.scrollToCell?.(s.activeCell, { align: "nearest" });
  } catch { /* ignore */ }
}

export function xlsxSelectCell(tabId: string, sheetIndex: number, address: string, opts?: { scroll?: boolean }): void {
  const addr = normalizeCellAddress(address) ?? address.toUpperCase();
  const s = getXlsxState(tabId);
  set(tabId, {
    activeSheet: sheetIndex, activeCell: addr, sheetCells: { ...s.sheetCells, [sheetIndex]: addr },
    editingCell: false, editFocus: null, draft: "",
  });
  syncViewerSelection(tabId, !!opts?.scroll);
  publishLocation(adapters.get(tabId), s.session, sheetIndex, addr);
  void fetchCell(tabId);
  syncExternal(tabId);
}

interface XlsxLoc { kind: string; sheet?: string; cell?: string }
function lastLocationOf(ad: AdapterRuntime): XlsxLoc | null {
  const fn = (ad as unknown as { getLastLocation?: () => XlsxLoc | null }).getLastLocation;
  return typeof fn === "function" ? fn.call(ad) : null;
}
function publishLocation(ad: AdapterRuntime | undefined, session: XlsxEditSessionM2 | null, sheetIndex: number, address: string): void {
  if (!ad || !session) return;
  const name = session.sheets[sheetIndex]?.name;
  if (!name) return;
  const fn = (ad as unknown as { handleLocation?: (loc: { kind: "xlsx"; sheet: string; cell: string }) => void }).handleLocation;
  try { fn?.call(ad, { kind: "xlsx", sheet: name, cell: address }); } catch { /* adapter location is best-effort */ }
}

function syncFromAdapter(tabId: string): void {
  const s = getXlsxState(tabId);
  const ad = adapters.get(tabId);
  if (!s.session || !ad || !s.editing) return;
  const loc = lastLocationOf(ad);
  if (!loc || loc.kind !== "xlsx") return;
  const names = s.session.sheets.map((x) => x.name);
  const sheetIndex = Math.max(0, names.indexOf(loc.sheet ?? ""));
  if (sheetIndex !== s.activeSheet) {
    const remembered = s.sheetCells[sheetIndex] ?? "A1";
    set(tabId, { activeSheet: sheetIndex, activeCell: remembered, sheetCells: { ...s.sheetCells, [sheetIndex]: remembered }, editingCell: false, editFocus: null, draft: "" });
    syncViewerSelection(tabId);
    publishLocation(ad, s.session, sheetIndex, remembered);
    void fetchCell(tabId);
    syncExternal(tabId);
    return;
  }
  const cell = normalizeCellAddress(loc.cell ?? "");
  if (cell && cell !== s.activeCell && !s.editingCell) {
    set(tabId, { activeCell: cell, sheetCells: { ...s.sheetCells, [sheetIndex]: cell } });
    syncViewerSelection(tabId);
    void fetchCell(tabId);
    syncExternal(tabId);
  }
}

function registerGuard(tabId: string, adapter: AdapterRuntime): void {
  unregisterDirtyHandler(tabId);
  registerDirtyHandler(tabId, {
    kind: "xlsx",
    isDirty: () => getXlsxState(tabId).dirty,
    save: () => saveXlsxAs(tabId, adapter),
    discard: () => discardXlsxForGuard(tabId),
    dispose: () => cleanupXlsx(tabId),
    onExternalChange: (ev: FileChangedEventM2) => {
      const cur = getXlsxState(tabId);
      if (!cur.session || ev.selfWrite || ev.fingerprint === cur.fingerprint) return;
      set(tabId, {
        conflictDiskFingerprint: ev.fingerprint,
        saveState: cur.dirty ? "conflict" : cur.saveState,
        error: "原文件已在外部修改；覆盖原件已被阻止，请另存为新表格。",
      });
      syncExternal(tabId);
      if (!conflictToasted.has(tabId)) {
        conflictToasted.add(tabId);
        toast("原文件已在外部修改；当前修改不会写回原文件，请另存为新表格");
      }
    },
  });
}

async function restoreDraft(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  if (!isTauri || !s.session || !s.docKey) return;
  try {
    const draft = await ipcM2.draftGet(s.docKey);
    if (!draft || draft.baseFingerprint !== s.fingerprint) return;
    const parsed = JSON.parse(draft.content) as { kind?: string; patches?: XlsxPatchM2[] };
    if (parsed.kind !== "quire-xlsx-edit-v1" || !Array.isArray(parsed.patches) || !parsed.patches.length) return;
    const session = getXlsxState(tabId).session;
    if (!session) return;
    const changed: Record<string, XlsxCellM2> = {};
    const baseline: Record<string, XlsxCellM2> = {};
    const undo: XlsxUndoEntry[] = [];
    for (const patch of parsed.patches) {
      if (!patch || typeof patch !== "object" || typeof patch.sheetIndex !== "number" || typeof patch.address !== "string") continue;
      try {
        const before = await ipcM2.xlsxCellGet(session.sessionId, patch.sheetIndex, patch.address);
        const res = await ipcM2.xlsxApplyPatches(session.sessionId, [patch]);
        const after = res.changed[0];
        if (!after) continue;
        const key = keyOf(patch.sheetIndex, patch.address);
        changed[key] = after;
        baseline[key] = before;
        undo.push({ sheetIndex: patch.sheetIndex, address: patch.address, before, after });
      } catch { /* skip invalid draft patch */ }
    }
    if (Object.keys(changed).length === 0) return;
    const count = Object.keys(changed).length;
    set(tabId, {
      changedCells: changed, baselineCells: baseline, overrideCells: { ...changed }, undo, redo: [],
      changedCount: count, dirty: true, saveState: "dirty",
    });
    await refreshRecalcOverrideCells(tabId);
    syncExternal(tabId);
    toast("已从本地草稿区恢复未保存的修改");
  } catch { /* ignore corrupted draft */ }
}

export async function setXlsxEditing(tabId: string, on: boolean, adapter: AdapterRuntime): Promise<void> {
  const cur = getXlsxState(tabId);
  if (!on) {
    if (!cur.editing) return;
    set(tabId, { editing: false, editingCell: false, editFocus: null, draft: "" });
    const v = viewers.get(tabId);
    if (v) { try { v.setSelectionColor("#1a73e8"); v.setSelection?.(cur.activeCell); } catch { /* ignore */ } }
    syncExternal(tabId);
    return;
  }
  if (cur.editing && cur.session) return;
  if (cur.loading) return;
  if (!isTauri) { toast("浏览器预览模式不支持表格编辑"); return; }
  if (cur.session) {
    // Re-enter with the existing in-memory session; scroll/selection preserved.
    const loc = lastLocationOf(adapter);
    const names = cur.session.sheets.map((x) => x.name);
    const sheetIndex = loc?.kind === "xlsx" ? Math.max(0, names.indexOf(loc.sheet ?? "")) : cur.activeSheet;
    const address = normalizeCellAddress((loc?.kind === "xlsx" ? loc.cell ?? "" : "") || cur.activeCell) ?? cur.activeCell;
    set(tabId, { editing: true, activeSheet: sheetIndex, activeCell: address, editingCell: false, editFocus: null, draft: "" });
    attachSessionRecalc(tabId, cur.session);
    syncViewerSelection(tabId);
    void fetchCell(tabId);
    void refreshRecalcOverrideCells(tabId);
    syncExternal(tabId);
    return;
  }
  set(tabId, { loading: true, errorMsg: null, editing: true });
  adapters.set(tabId, adapter);
  try {
    const session = await ipcM2.xlsxEditOpen(adapter.handle.docId, adapter.handle.rev);
    const ro = computeReadOnly(session);
    const names = session.sheets.map((x) => x.name);
    const loc = lastLocationOf(adapter);
    const sheetIndex = loc?.kind === "xlsx" ? Math.max(0, names.indexOf(loc.sheet ?? "")) : 0;
    const address = normalizeCellAddress((loc?.kind === "xlsx" ? loc.cell ?? "" : "") || "A1") ?? "A1";
    let docKey = "";
    try { docKey = (await ipcM2.documentResolve(adapter.handle.docId, adapter.handle.rev)).docKey; } catch { /* draft key optional */ }
    set(tabId, {
      session, docKey, loading: false, errorMsg: null, editing: true,
      activeSheet: sheetIndex, activeCell: address, sheetCells: { [sheetIndex]: address },
      cell: null, cellLoading: false, draft: "", editingCell: false, editFocus: null,
      changedCells: {}, baselineCells: {}, overrideCells: {}, undo: [], redo: [],
      dirty: false, changedCount: 0, saveState: ro.readOnly ? "readonly" : "idle", error: null,
      conflictDiskFingerprint: null, warnings: session.warnings, overwriteRecommended: session.overwriteRecommended,
      readOnly: ro.readOnly, readOnlyReason: ro.reason, fingerprint: session.fingerprint, saving: false,
    });
    registerGuard(tabId, adapter);
    attachSessionRecalc(tabId, session);
    adapters.set(tabId, adapter);
    const off = adapter.subscribe(() => syncFromAdapter(tabId));
    const oldOff = unsubs.get(tabId);
    if (oldOff) oldOff();
    unsubs.set(tabId, off);
    void ipcM2.watchDocument(adapter.handle.docId, adapter.handle.rev).catch(() => undefined);
    syncViewerSelection(tabId);
    await restoreDraft(tabId);
    await fetchCell(tabId);
    await refreshRecalcOverrideCells(tabId);
    syncExternal(tabId);
    if (ro.readOnly && ro.reason) toast(ro.reason);
  } catch (e) {
    const msg = m2ErrorCode(e) === "UNSUPPORTED_FORMAT" ? "此工作簿暂不支持编辑（加密或格式受限）" : `无法进入表格编辑：${errText(e)}`;
    set(tabId, { loading: false, editing: false, errorMsg: msg, error: msg, saveState: "error" });
    syncExternal(tabId);
    toast(msg);
  }
}

export function xlsxBeginEdit(tabId: string, initial?: string, focus: "cell" | "bar" = "cell"): boolean {
  const s = getXlsxState(tabId);
  if (!s.session || !s.editing) return false;
  if (s.readOnly) {
    toast(s.readOnlyReason || "此工作簿已设为只读锁定");
    return false;
  }
  const draft = initial !== undefined ? initial : cellInputText(s.cell);
  set(tabId, { editingCell: true, editFocus: focus, draft, formulaCaret: draft.length });
  return true;
}

export function xlsxStartBarEdit(tabId: string): boolean {
  const s = getXlsxState(tabId);
  if (!s.session || !s.editing) return false;
  if (s.readOnly) return false;
  if (s.editingCell) { set(tabId, { editFocus: "bar" }); return true; }
  return xlsxBeginEdit(tabId, cellInputText(s.cell), "bar");
}

export function xlsxUpdateDraft(tabId: string, text: string, caret?: number): void {
  if (!getXlsxState(tabId).editingCell) return;
  set(tabId, { draft: text, formulaCaret: caret ?? text.length });
}

export function xlsxSetFormulaCaret(tabId: string, caret: number): void {
  const s = getXlsxState(tabId);
  if (!s.editingCell) return;
  const next = Math.max(0, Math.min(caret, s.draft.length));
  if (next !== s.formulaCaret) set(tabId, { formulaCaret: next });
}

/** Insert a picked/dragged cell range reference into the formula draft at the caret. */
export function xlsxInsertFormulaReference(tabId: string, range: CellRange, caret?: number): boolean {
  const s = getXlsxState(tabId);
  if (!s.editingCell || !s.draft.startsWith("=")) return false;
  const at = caret ?? s.formulaCaret;
  const res = insertReferenceInFormulaDraft(s.draft, at, range);
  set(tabId, { draft: res.draft, formulaCaret: res.caret });
  return true;
}

/** Move the reference token near the caret with an arrow key (returns true if consumed). */
export function xlsxMoveFormulaRef(tabId: string, key: ArrowKey, caretOverride?: number): boolean {
  const s = getXlsxState(tabId);
  if (!s.editingCell || !s.draft.startsWith("=")) return false;
  const res = moveReferenceInFormulaDraft(s.draft, caretOverride ?? s.formulaCaret, key);
  if (!res.moved) return false;
  set(tabId, { draft: res.draft, formulaCaret: res.caret });
  return true;
}

export function xlsxCancelEdit(tabId: string): void {
  set(tabId, { editingCell: false, editFocus: null, draft: "", formulaCaret: 0 });
}

function attachSessionRecalc(tabId: string, session: XlsxEditSessionM2): void {
  adoptRecalcSession(tabId, session.sessionId, session.formulaCount ?? 0, session.sheets);
  const oldSub = recalcSubs.get(tabId);
  if (oldSub) oldSub();
  recalcSubs.set(tabId, subscribeRecalcResult(tabId, () => { void refreshRecalcOverrideCells(tabId); }));
}

/** Read every worksheet's session window and overlay all recalculated/formula/error cells so cross-sheet dependents refresh in the UI. */
export async function refreshRecalcOverrideCells(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  const session = s.session;
  if (!session) return;
  const updates: Record<string, XlsxCellM2> = {};
  const chunkCols = 25;
  const rowsPerChunk = Math.max(1, Math.floor(20_000 / chunkCols));
  for (let sheetIndex = 0; sheetIndex < session.sheets.length; sheetIndex += 1) {
    const info = session.sheets[sheetIndex];
    if (!info) continue;
    const maxRows = Math.min(Math.max(0, info.rowCount), 1200);
    const maxCols = Math.min(Math.max(0, info.columnCount), 50);
    if (maxRows <= 0 || maxCols <= 0) continue;
    for (let r = 0; r < maxRows; r += rowsPerChunk) {
      const rc = Math.min(rowsPerChunk, maxRows - r);
      for (let c = 0; c < maxCols; c += chunkCols) {
        const cc = Math.min(chunkCols, maxCols - c);
        let win;
        try {
          win = await ipcM2.xlsxReadWindow(session.sessionId, sheetIndex, r, rc, c, cc);
        } catch { return; }
        for (let rr = 0; rr < win.cells.length; rr += 1) {
          const rowCells = win.cells[rr] ?? [];
          for (let k = 0; k < rowCells.length; k += 1) {
            const cell = rowCells[k];
            if (!cell) continue;
            const key = keyOf(sheetIndex, cell.address);
            const relevant = Boolean(cell.formula) || cell.valueType === "error" || cell.unsupported
              || cell.recalcState === "recalculated" || cell.recalcState === "unsupported";
            if (relevant) updates[key] = cell;
          }
        }
      }
    }
  }
  const cur = getXlsxState(tabId);
  if (!cur.session || cur.session.sessionId !== session.sessionId) return;
  const activeKey = keyOf(cur.activeSheet, cur.activeCell);
  const activeCell = updates[activeKey] ?? null;
  set(tabId, {
    overrideCells: { ...cur.overrideCells, ...updates },
    ...(activeCell ? { cell: activeCell } : {}),
  });
}

async function applySinglePatch(tabId: string, patch: XlsxPatchM2, entry: XlsxUndoEntry): Promise<boolean> {
  const s = getXlsxState(tabId);
  const session = s.session;
  if (!session) return false;
  try {
    const res = await ipcM2.xlsxApplyPatches(session.sessionId, [patch]);
    noteRecalcSummary(tabId, res.recalc);
    const after = res.changed[0] ?? entry.after;
    const key = keyOf(patch.sheetIndex, patch.address);
    const cur = getXlsxState(tabId);
    if (!cur.baselineCells[key]) {
      set(tabId, { baselineCells: { ...cur.baselineCells, [key]: entry.before } });
    }
    recomputeChanged(tabId, key, after);
    const cur2 = getXlsxState(tabId);
    set(tabId, {
      overrideCells: { ...cur2.overrideCells, [key]: after },
      undo: [...cur2.undo, { ...entry, after }],
      redo: [],
      cell: cur2.activeSheet === patch.sheetIndex && cur2.activeCell === patch.address ? after : cur2.cell,
      error: null,
    });
    if (cur2.activeSheet === patch.sheetIndex && cur2.activeCell === patch.address) {
      set(tabId, { cell: after });
    }
    const rec = res.recalc;
    if (rec && rec.status === "done" && (rec.changedCount > 0 || rec.errorCount > 0 || rec.unsupportedCount > 0)) {
      await refreshRecalcOverrideCells(tabId);
    }
    syncExternal(tabId);
    scheduleDraft(tabId);
    return true;
  } catch (e) {
    const msg = errText(e);
    set(tabId, { error: msg, saveState: "error", errorMsg: msg });
    syncExternal(tabId);
    toast(`修改失败：${msg}`);
    return false;
  }
}

export async function xlsxCommitEdit(
  tabId: string,
  move?: "down" | "up" | "right" | "left",
): Promise<void> {
  const s = getXlsxState(tabId);
  if (!s.session || !s.editingCell) {
    if (move) xlsxMoveSelection(tabId, move);
    return;
  }
  const address = s.activeCell;
  const sheetIndex = s.activeSheet;
  const draft = s.draft;
  let before = s.cell;
  if (!before) {
    try { before = await ipcM2.xlsxCellGet(s.session.sessionId, sheetIndex, address); } catch { before = null; }
  }
  if (cellInputText(before) === draft) {
    set(tabId, { editingCell: false, editFocus: null, draft: "" });
    if (move) xlsxMoveSelection(tabId, move);
    return;
  }
  const patch = cellPatchFromDraft(sheetIndex, address, draft);
  const afterGuess: XlsxCellM2 = before ?? {
    address, valueType: "empty", value: null, display: "", formula: null, style: null,
  };
  const ok = await applySinglePatch(tabId, patch, { sheetIndex, address, before: afterGuess, after: afterGuess });
  if (!ok) return;
  set(tabId, { editingCell: false, editFocus: null, draft: "" });
  if (move) xlsxMoveSelection(tabId, move);
  syncExternal(tabId);
}

export function xlsxMoveSelection(tabId: string, move: "down" | "up" | "right" | "left"): void {
  const s = getXlsxState(tabId);
  if (!s.editing || s.editingCell) return;
  const pos = parseCellAddress(s.activeCell);
  if (!pos) return;
  let { row, col } = pos;
  if (move === "down") row = Math.min(1048576, row + 1);
  else if (move === "up") row = Math.max(1, row - 1);
  else if (move === "right") col = Math.min(16384, col + 1);
  else col = Math.max(1, col - 1);
  xlsxSelectCell(tabId, s.activeSheet, addressFromRowCol(row, col), { scroll: true });
}

export async function xlsxClearSelected(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  if (!s.session || !s.editing || s.readOnly) {
    if (s.readOnly) toast(s.readOnlyReason || "此工作簿已设为只读锁定");
    return;
  }
  let before = s.cell;
  if (!before) {
    try { before = await ipcM2.xlsxCellGet(s.session.sessionId, s.activeSheet, s.activeCell); } catch { return; }
  }
  if (before && before.valueType === "empty" && !before.formula) return;
  if (!before) return;
  const patch: XlsxPatchM2 = { kind: "clear", sheetIndex: s.activeSheet, address: s.activeCell };
  await applySinglePatch(tabId, patch, { sheetIndex: s.activeSheet, address: s.activeCell, before, after: before });
}

export async function xlsxUndo(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  if (!s.session || s.readOnly || !s.undo.length) return;
  const entry = s.undo[s.undo.length - 1];
  const patch = cellToPatch(entry.sheetIndex, entry.address, entry.before);
  try {
    const res = await ipcM2.xlsxApplyPatches(s.session.sessionId, [patch]);
    noteRecalcSummary(tabId, res.recalc);
    const now = res.changed[0] ?? entry.before;
    const key = keyOf(entry.sheetIndex, entry.address);
    recomputeChanged(tabId, key, now);
    const cur = getXlsxState(tabId);
    set(tabId, {
      overrideCells: { ...cur.overrideCells, [key]: now },
      undo: cur.undo.slice(0, -1), redo: [...cur.redo, entry],
      cell: cur.activeSheet === entry.sheetIndex && cur.activeCell === entry.address ? now : cur.cell,
      saveState: cur.changedCount > 0 ? "dirty" : "idle",
    });
    const rec = res.recalc;
    if (rec && rec.status === "done" && (rec.changedCount > 0 || rec.errorCount > 0 || rec.unsupportedCount > 0)) {
      await refreshRecalcOverrideCells(tabId);
    }
    syncExternal(tabId);
    scheduleDraft(tabId);
  } catch (e) {
    toast(`撤销失败：${errText(e)}`);
  }
}

export async function xlsxRedo(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  if (!s.session || s.readOnly || !s.redo.length) return;
  const entry = s.redo[s.redo.length - 1];
  const patch = cellToPatch(entry.sheetIndex, entry.address, entry.after);
  try {
    const res = await ipcM2.xlsxApplyPatches(s.session.sessionId, [patch]);
    noteRecalcSummary(tabId, res.recalc);
    const now = res.changed[0] ?? entry.after;
    const key = keyOf(entry.sheetIndex, entry.address);
    recomputeChanged(tabId, key, now);
    const cur = getXlsxState(tabId);
    set(tabId, {
      overrideCells: { ...cur.overrideCells, [key]: now },
      redo: cur.redo.slice(0, -1), undo: [...cur.undo, entry],
      cell: cur.activeSheet === entry.sheetIndex && cur.activeCell === entry.address ? now : cur.cell,
      saveState: cur.changedCount > 0 ? "dirty" : "idle",
    });
    const rec = res.recalc;
    if (rec && rec.status === "done" && (rec.changedCount > 0 || rec.errorCount > 0 || rec.unsupportedCount > 0)) {
      await refreshRecalcOverrideCells(tabId);
    }
    syncExternal(tabId);
    scheduleDraft(tabId);
  } catch (e) {
    toast(`重做失败：${errText(e)}`);
  }
}

export async function xlsxCopySelected(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  const text = cellInputText(s.editingCell ? ({ address: s.activeCell, valueType: "string", value: s.draft, display: s.draft, formula: null, style: null }) : s.cell);
  try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
}

export async function xlsxPasteToSelected(tabId: string): Promise<void> {
  const s = getXlsxState(tabId);
  if (!s.editing || s.readOnly) return;
  let text = "";
  try { text = await navigator.clipboard.readText(); } catch { return; }
  xlsxBeginEdit(tabId, text.replace(/\r?\n.*$/s, ""), "cell");
  await xlsxCommitEdit(tabId);
}

function resetXlsxSession(tabId: string): void {
  const s = getXlsxState(tabId);
  if (s.session) void ipcM2.xlsxEditClose(s.session.sessionId).catch(() => undefined);
  const timer = draftTimers.get(tabId);
  if (timer) window.clearTimeout(timer);
  draftTimers.delete(tabId);
  const sub = recalcSubs.get(tabId);
  if (sub) { sub(); recalcSubs.delete(tabId); }
  if (s.docKey) void ipcM2.draftDelete(s.docKey).catch(() => undefined);
  set(tabId, {
    session: null, changedCells: {}, baselineCells: {}, overrideCells: {}, undo: [], redo: [],
    dirty: false, changedCount: 0, saveState: "idle", error: null, errorMsg: null,
    conflictDiskFingerprint: null, editingCell: false, editFocus: null, draft: "", cell: null,
  });
  syncExternal(tabId);
}

/** Guard discard (closing tab/window): drop in-memory session, leave edit mode without reopening. */
export function discardXlsxForGuard(tabId: string): void {
  resetXlsxSession(tabId);
  set(tabId, { editing: false });
  syncExternal(tabId);
}

export async function xlsxDiscardChanges(tabId: string, adapter?: AdapterRuntime): Promise<void> {
  const s = getXlsxState(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.session) return;
  resetXlsxSession(tabId);
  if (!ad) return;
  try {
    const session = await ipcM2.xlsxEditOpen(ad.handle.docId, ad.handle.rev);
    const ro = computeReadOnly(session);
    set(tabId, {
      session, fingerprint: session.fingerprint, warnings: session.warnings,
      overwriteRecommended: session.overwriteRecommended, readOnly: ro.readOnly,
      readOnlyReason: ro.reason, saveState: ro.readOnly ? "readonly" : "idle",
      overrideCells: {},
    });
    attachSessionRecalc(tabId, session);
    await fetchCell(tabId);
    syncExternal(tabId);
    toast("已放弃未保存的修改");
  } catch (e) {
    set(tabId, { error: errText(e), errorMsg: errText(e), editing: false });
    syncExternal(tabId);
  }
}

function commitSavedBaseline(tabId: string): void {
  const s = getXlsxState(tabId);
  const baseline = { ...s.baselineCells };
  for (const [key, cell] of Object.entries(s.changedCells)) baseline[key] = cell;
  set(tabId, {
    baselineCells: baseline, changedCells: {}, changedCount: 0, dirty: false,
    saveState: "saved", error: null, conflictDiskFingerprint: null, saving: false,
  });
  syncExternal(tabId);
  const old = savedTimers.get(tabId);
  if (old) window.clearTimeout(old);
  savedTimers.set(tabId, window.setTimeout(() => {
    savedTimers.delete(tabId);
    const cur = getXlsxState(tabId);
    if (cur.saveState === "saved" && !cur.dirty) { set(tabId, { saveState: "idle" }); syncExternal(tabId); }
  }, 1800));
  if (s.docKey) void ipcM2.draftDelete(s.docKey).catch(() => undefined);
}

export async function saveXlsxAs(tabId: string, adapter?: AdapterRuntime): Promise<boolean> {
  const s = getXlsxState(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.session || !ad) return false;
  if (!isTauri) { toast("浏览器预览模式不支持另存为"); return false; }
  if (s.readOnly) { toast(s.readOnlyReason || "此工作簿已设为只读锁定"); return false; }
  if (!s.dirty) { toast("没有需要保存的单元格修改"); return false; }
  const target = await pickSavePath(defaultXlsxEditedName(ad.handle.path), [{ name: "Excel 工作簿", extensions: ["xlsx"] }]);
  if (!target) return false;
  set(tabId, { saving: true, saveState: "saving", error: null, errorMsg: null });
  syncExternal(tabId);
  try {
    let overwrite = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await ipcM2.xlsxSaveAs(s.session.sessionId, target, overwrite);
        commitSavedBaseline(tabId);
        toast(savedToast(tabId, res.targetPath ? res.targetPath.split(/[\\/]/).pop() : undefined));
        if (s.warnings.length) toast("已保留复杂元素告警：请保留原文件作为备份");
        return true;
      } catch (e) {
        if (m2ErrorCode(e) === "TARGET_EXISTS" && !overwrite) {
          if (!window.confirm("目标文件已存在，是否覆盖？")) {
            set(tabId, { saving: false, saveState: s.dirty ? "dirty" : "idle" });
            syncExternal(tabId);
            return false;
          }
          overwrite = true;
          continue;
        }
        throw e;
      }
    }
    return false;
  } catch (e) {
    const msg = errText(e);
    set(tabId, { saving: false, saveState: "error", error: msg, errorMsg: msg });
    syncExternal(tabId);
    toast(`另存为新表格失败：${msg}`);
    return false;
  }
}

export async function overwriteXlsx(tabId: string, adapter?: AdapterRuntime): Promise<boolean> {
  const s = getXlsxState(tabId);
  const ad = adapter ?? adapters.get(tabId);
  if (!s.session || !ad) return false;
  if (s.readOnly) { toast(s.readOnlyReason || "此工作簿已设为只读锁定"); return false; }
  if (!s.overwriteRecommended || s.warnings.length > 0) {
    toast("此工作簿包含复杂元素（宏/透视表/图表/嵌入对象），严禁覆盖原件，请另存为新表格");
    return false;
  }
  if (!s.dirty) { toast("没有需要保存的单元格修改"); return false; }
  set(tabId, { saving: true, saveState: "saving", error: null, errorMsg: null });
  syncExternal(tabId);
  try {
    const res = await ipcM2.xlsxOverwrite(s.session.sessionId, s.fingerprint, false);
    const nextFp = res.fingerprint;
    const nextSession = { ...s.session, fingerprint: nextFp };
    set(tabId, { session: nextSession, fingerprint: nextFp, saving: false });
    commitSavedBaseline(tabId);
    toast(savedToast(tabId, res.targetPath ? res.targetPath.split(/[\\/]/).pop() : undefined));
    // Close editing session state and reload the overwritten file so the reader shows the saved state.
    const oldId = nextSession.sessionId;
    cleanupXlsx(tabId, false);
    void ipcM2.xlsxEditClose(oldId).catch(() => undefined);
    const { reopenTab } = await import("../../stores/workspaceStore");
    await reopenTab(tabId);
    return true;
  } catch (e) {
    const code = m2ErrorCode(e);
    const msg = code === "CONFLICT"
      ? "原文件已在外部修改，覆盖已取消，请另存为新表格"
      : code === "XLSX_FEATURE_RISK"
        ? "此工作簿包含复杂元素，严禁覆盖原件，请另存为新表格"
        : errText(e);
    set(tabId, {
      saving: false, saveState: code === "CONFLICT" ? "conflict" : "error",
      error: msg, errorMsg: msg,
      ...(code === "CONFLICT" ? { conflictDiskFingerprint: "conflict" } : {}),
    });
    syncExternal(tabId);
    toast(`覆盖失败：${msg}`);
    return false;
  }
}

export function cleanupXlsx(tabId: string, emitExternal = true): void {
  const s = states.get(tabId);
  const off = unsubs.get(tabId);
  if (off) { off(); unsubs.delete(tabId); }
  const dt = draftTimers.get(tabId);
  if (dt) window.clearTimeout(dt);
  draftTimers.delete(tabId);
  const st = savedTimers.get(tabId);
  if (st) window.clearTimeout(st);
  savedTimers.delete(tabId);
  conflictToasted.delete(tabId);
  adapters.delete(tabId);
  viewers.delete(tabId);
  const recalcSub = recalcSubs.get(tabId);
  if (recalcSub) { recalcSub(); recalcSubs.delete(tabId); }
  if (s?.session) void ipcM2.xlsxEditClose(s.session.sessionId).catch(() => undefined);
  states.delete(tabId);
  if (emitExternal) {
    unregisterDirtyHandler(tabId);
    notifyExternalDirty();
    emit();
  }
}

