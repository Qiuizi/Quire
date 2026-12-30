//! M3-C DOCX property-level editing state (never structural edits).
import { createStore } from "../lib/store";
import type { DocxBlock, DocxEditSession, DocxPatch } from "../services/contractM3";
import { docxBlockEditable } from "../viewers/office/docxBlockModel";

export interface DocxEditState {
  session: DocxEditSession | null;
  blocks: DocxBlock[];
  patches: DocxPatch[];
  history: DocxPatch[][];
  historyIndex: number;
  dirty: boolean;
  saving: boolean;
  saveState: "idle" | "saving" | "saved" | "failed";
  active: boolean;
  activeTabId: string | null;
  selectedIndex: number;
}
const INITIAL: DocxEditState = { session: null, blocks: [], patches: [], history: [], historyIndex: -1, dirty: false, saving: false, saveState: "idle", active: false, activeTabId: null, selectedIndex: 0 };
const store = createStore<DocxEditState>("quire.docxEdit.v1", () => INITIAL, () => INITIAL, { persist: false });
export function useDocxEdit(): DocxEditState { return store.use(); }
export function getDocxEdit(): DocxEditState { return store.get(); }
export function setDocxEdit(patch: Partial<DocxEditState>): void { store.set({ ...store.get(), ...patch }); }
export function resetDocxEdit(): void { store.set({ ...INITIAL }); }
/** Enter/leave DOCX edit mode without touching the text editor pipeline (DOCX never uses read_text_for_edit). */
export function setDocxEditing(tabId: string, on: boolean): void {
  const cur = store.get();
  if (on) store.set({ ...cur, active: true, activeTabId: tabId, selectedIndex: 0 });
  else store.set({ ...cur, active: false, activeTabId: null });
}
export function setDocxSelectedIndex(index: number): void {
  store.set({ ...store.get(), selectedIndex: Math.max(0, index) });
}
export function selectedDocxBlock(state: DocxEditState): DocxBlock | null {
  return state.blocks.find((b) => b.paragraphIndex === state.selectedIndex) ?? state.blocks.find(docxBlockEditable) ?? state.blocks[0] ?? null;
}

/** Complex blocks are locked: reject any patch target and keep other edits intact. */
export function guardReadOnlyPatch(blocks: DocxBlock[], patch: DocxPatch): { ok: true } | { ok: false; reasons: string[] } {
  const idxs = "paragraphIndex" in patch ? [patch.paragraphIndex] : "paragraphIndexes" in patch ? patch.paragraphIndexes : [];
  for (const idx of idxs) {
    const b = blocks.find((x) => x.paragraphIndex === idx);
    if (!b) return { ok: false, reasons: ["blockNotFound"] };
    if (!docxBlockEditable(b)) return { ok: false, reasons: b.readOnlyReasons.length ? b.readOnlyReasons : ["complexBlock"] };
  }
  return { ok: true };
}

export function pushDocxPatch(patch: DocxPatch): boolean {
  const cur = store.get();
  const guard = guardReadOnlyPatch(cur.blocks, patch);
  if (!guard.ok) return false;
  const patches = [...cur.patches, patch];
  const history = cur.history.slice(0, cur.historyIndex + 1).concat([patches]);
  store.set({ ...cur, patches, history, historyIndex: history.length - 1, dirty: true, saveState: "idle" });
  return true;
}
export function undDocxPatch(): void {
  const cur = store.get();
  if (cur.historyIndex <= 0) return;
  const idx = cur.historyIndex - 1;
  store.set({ ...cur, patches: cur.history[idx] ?? [], historyIndex: idx, dirty: true });
}
export function redoDocxPatch(): void {
  const cur = store.get();
  if (cur.historyIndex >= cur.history.length - 1) return;
  const idx = cur.historyIndex + 1;
  store.set({ ...cur, patches: cur.history[idx] ?? [], historyIndex: idx, dirty: true });
}
export function clearDocxDraft(): void { resetDocxEdit(); }

