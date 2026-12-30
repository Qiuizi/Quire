import { useSyncExternalStore } from "react";
import { ipcM2 } from "../../services/ipcM2";
import type { SheetInfoM2, XlsxFunctionInfo, XlsxRecalcCell, XlsxRecalcResult, XlsxRecalcSummary, XlsxFormulaIssue } from "../../services/contractM2";
import { mapRecalcError, pillText } from "../../viewers/office/xlsxFormulaDict";
import { toast } from "../../stores/notificationStore";

export interface RecalcState { sessionId: string | null; formulaCount: number; summary: XlsxRecalcSummary | null; requestedStatus: string | null; requestId: string | null; staleCount: number; errors: XlsxFormulaIssue[]; errorTotal: number; catalog: XlsxFunctionInfo[]; changedCells: XlsxRecalcCell[]; sheets: SheetInfoM2[]; }
const EMPTY: RecalcState = { sessionId: null, formulaCount: 0, summary: null, requestedStatus: null, requestId: null, staleCount: 0, errors: [], errorTotal: 0, catalog: [], changedCells: [], sheets: [] };
const states = new Map<string, RecalcState>();
const listeners = new Set<() => void>();
const recalcResultListeners = new Map<string, Set<(r: XlsxRecalcResult) => void>>();
function emit() { listeners.forEach((f) => f()); }
function get(tabId: string): RecalcState { return states.get(tabId) ?? EMPTY; }
function set(tabId: string, p: Partial<RecalcState>): void { states.set(tabId, { ...get(tabId), ...p }); emit(); }
export function useRecalcState(tabId: string): RecalcState { return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => get(tabId), () => get(tabId)); }
export function getRecalcState(tabId: string): RecalcState { return get(tabId); }
/** Point the recalc store at the edit session so F9 operates on the same workbook session. */
export function adoptRecalcSession(tabId: string, sessionId: string, formulaCount: number, sheets?: SheetInfoM2[]): void {
  const prev = get(tabId);
  if (prev.sessionId === sessionId) {
    const patch: Partial<RecalcState> = {};
    if (formulaCount !== prev.formulaCount) patch.formulaCount = formulaCount;
    if (sheets && sheets.length && prev.sheets !== sheets) patch.sheets = sheets;
    if (Object.keys(patch).length) set(tabId, patch);
    return;
  }
  if (prev.sessionId) void ipcM2.xlsxEditClose(prev.sessionId).catch(() => undefined);
  set(tabId, { sessionId, formulaCount, summary: prev.summary, changedCells: [], errors: [], errorTotal: 0, sheets: sheets ?? [] });
}
export function subscribeRecalcResult(tabId: string, fn: (r: XlsxRecalcResult) => void): () => void {
  let setForTab = recalcResultListeners.get(tabId);
  if (!setForTab) { setForTab = new Set(); recalcResultListeners.set(tabId, setForTab); }
  setForTab.add(fn);
  return () => { setForTab?.delete(fn); };
}
function notifyRecalcResult(tabId: string, r: XlsxRecalcResult): void {
  const ls = recalcResultListeners.get(tabId);
  if (!ls) return;
  ls.forEach((fn) => { try { fn(r); } catch { /* ignore */ } });
}
export async function ensureRecalcSession(tabId: string, docId: number, rev: number): Promise<void> {
  const cur = get(tabId);
  if (cur.sessionId) return;
  try {
    const s = await ipcM2.xlsxEditOpen(docId, rev);
    const formulaCount = s.formulaCount ?? 0;
    if (!formulaCount) { set(tabId, { sessionId: s.sessionId, formulaCount: 0, changedCells: [], sheets: s.sheets ?? [] }); return; }
    const summary: XlsxRecalcSummary | null = s.recalcStatus ? { status: s.recalcStatus, sessionRevision: 0, formulaCount, changedCount: 0, errorCount: 0, circularCount: 0, unsupportedCount: 0, unsupportedFunctions: [], durationMs: 0 } : null;
    set(tabId, { sessionId: s.sessionId, formulaCount, summary, changedCells: [], sheets: s.sheets ?? [] });
    if (s.fullCalcOnLoad || s.recalcStatus === "idle") await recalcXlsx(tabId, s.sessionId);
  } catch { /* read mode session failure keeps pill hidden */ }
}
export function noteRecalcSummary(tabId: string, summary: XlsxRecalcSummary | null | undefined): void {
  if (!summary) return;
  const prev = get(tabId);
  const staleCount = summary.status === "stale" ? prev.staleCount + 1 : 0;
  if (summary.status === "stale" && staleCount > 3) { set(tabId, { staleCount: 0, summary: { ...summary, status: "idle" } }); toast("连续重新触发次数过多，已停止自动重算"); return; }
  set(tabId, { summary, staleCount, formulaCount: summary.formulaCount });
}
export async function recalcXlsx(tabId: string, sessionIdOverride?: string): Promise<void> {
  const cur = get(tabId);
  const sessionId = sessionIdOverride ?? cur.sessionId;
  if (!sessionId) return;
  const requestId = `recalc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  set(tabId, { requestId, summary: cur.summary ? { ...cur.summary, status: "running" } : { status: "running", sessionRevision: 0, formulaCount: cur.formulaCount, changedCount: 0, errorCount: 0, circularCount: 0, unsupportedCount: 0, unsupportedFunctions: [], durationMs: 0 } });
  try {
    const r: XlsxRecalcResult = await ipcM2.xlsxRecalculate(sessionId, null, requestId);
    noteRecalcSummary(tabId, r);
    set(tabId, { changedCells: r.changedCells ?? [] });
    notifyRecalcResult(tabId, r);
    if ((r.errorCount ?? 0) + (r.unsupportedCount ?? 0) > 0) void loadRecalcErrors(tabId);
  } catch (e) {
    const msg = mapRecalcError(e);
    if (msg === "公式过多，无法重算，显示的是文件中保存的结果") { set(tabId, { summary: cur.summary }); toast(msg); }
    else { set(tabId, { summary: cur.summary ? { ...cur.summary, status: "idle" } : null }); toast(msg); }
  } finally { set(tabId, { requestId: null }); }
}
export async function cancelRecalc(tabId: string): Promise<void> {
  const cur = get(tabId);
  if (!cur.requestId) return;
  try { await ipcM2.xlsxRecalculateCancel(cur.requestId); toast("已请求取消重算"); } catch { /* ignore */ }
}
export async function loadRecalcErrors(tabId: string, offset = 0, limit = 100): Promise<void> {
  const cur = get(tabId);
  if (!cur.sessionId) return;
  try {
    const r = await ipcM2.xlsxRecalcErrors(cur.sessionId, offset, limit);
    set(tabId, { errors: offset > 0 ? [...cur.errors, ...r.items] : r.items, errorTotal: r.total });
  }
  catch { toast("表格会话已失效，请重新打开"); }
}
export async function loadFunctionCatalog(tabId: string): Promise<void> {
  const cur = get(tabId);
  if (cur.catalog.length) return;
  try { set(tabId, { catalog: await ipcM2.xlsxFunctionCatalog() }); } catch { /* ignore */ }
}
export function pillLabelFor(tabId: string): string {
  const s = get(tabId);
  if (s.requestedStatus === "stale" && s.staleCount > 3) return "未重算";
  return pillText(s.summary?.status ?? "notNeeded", s.summary?.errorCount ?? 0, s.summary?.unsupportedCount ?? 0, s.formulaCount);
}
