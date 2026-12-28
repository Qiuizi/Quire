//! M3-C DOCX property-level editing state (never structural edits).
import { createStore } from "../lib/store";
import type { DocxBlock, DocxEditSession, DocxPatch } from "../services/contractM3";

export interface DocxEditState {
  session: DocxEditSession | null;
  blocks: DocxBlock[];
  patches: DocxPatch[];
  history: DocxPatch[][];
  historyIndex: number;
  dirty: boolean;
  saving: boolean;
  saveState: "idle" | "saving" | "saved" | "failed";
}
const INITIAL: DocxEditState = { session: null, blocks: [], patches: [], history: [], historyIndex: -1, dirty: false, saving: false, saveState: "idle" };
const store = createStore<DocxEditState>("quire.docxEdit.v1", () => INITIAL, () => INITIAL, { persist: false });
export function useDocxEdit(): DocxEditState { return store.use(); }
export function getDocxEdit(): DocxEditState { return store.get(); }
export function setDocxEdit(patch: Partial<DocxEditState>): void { store.set({ ...store.get(), ...patch }); }
export function resetDocxEdit(): void { store.set({ ...INITIAL }); }

/** Complex blocks are locked: reject any patch target and keep other edits intact. */
export function guardReadOnlyPatch(blocks: DocxBlock[], patch: DocxPatch): { ok: true } | { ok: false; reasons: string[] } {
  const b = blocks.find((x) => x.paragraphIndex === patch.paragraphIndex);
  if (!b) return { ok: false, reasons: ["blockNotFound"] };
  if (!b.editable) return { ok: false, reasons: b.readOnlyReasons.length ? b.readOnlyReasons : ["complexBlock"] };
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