//! M3-C CSV lightweight cell editing state (values are strings; leading zeros preserved).
import { createStore } from "../lib/store";
import type { CsvPatch, CsvSession } from "../services/contractM3";

export interface CsvEditState {
  session: CsvSession | null;
  rows: string[][];
  rowStart: number;
  patches: CsvPatch[];
  dirty: boolean;
  editing: { row: number; col: number; value: string } | null;
  saveState: "idle" | "saving" | "saved" | "failed";
}
const INITIAL: CsvEditState = { session: null, rows: [], rowStart: 0, patches: [], dirty: false, editing: null, saveState: "idle" };
const store = createStore<CsvEditState>("quire.csvEdit.v1", () => INITIAL, () => INITIAL, { persist: false });
export function useCsvEdit(): CsvEditState { return store.use(); }
export function getCsvEdit(): CsvEditState { return store.get(); }
export function setCsvEdit(patch: Partial<CsvEditState>): void { store.set({ ...store.get(), ...patch }); }
export function resetCsvEdit(): void { store.set({ ...INITIAL }); }

/** Apply local patches to a window, keeping untouched cells byte-for-byte identical strings (e.g. "00123"). */
export function applyLocalCsvPatches(rows: string[][], rowStart: number, patches: CsvPatch[], columnCount: number): string[][] {
  const next = rows.map((r) => [...r]);
  for (const p of patches) {
    const r = p.row - rowStart;
    if (r < 0 || r >= next.length || p.col < 0 || p.col >= columnCount) continue;
    while (next[r].length < columnCount) next[r].push("");
    if ("clear" in p && p.clear) next[r][p.col] = "";
    else if ("value" in p) next[r][p.col] = String(p.value);
  }
  return next;
}

export function isCsvSessionEditable(session: CsvSession | null): boolean {
  return Boolean(session && session.editable);
}
export function csvReadOnlyLabel(session: CsvSession | null): string | null {
  if (!session || session.editable) return null;
  if (session.readOnlyReason === "largeFile") return "只读锁定（大文件）";
  return "只读锁定（文件属性）";
}