//! M2 command palette state (global Ctrl+K). Session-only; never persisted.

import { createStore } from "../lib/store";

export type PaletteScope = "all" | "documents" | "fulltext" | "commands";

export interface CommandPaletteState {
  open: boolean;
  query: string;
  scope: PaletteScope;
}

const DEFAULTS: CommandPaletteState = { open: false, query: "", scope: "all" };

function normalize(raw: unknown): CommandPaletteState {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.open === "boolean") out.open = r.open;
  if (typeof r.query === "string") out.query = r.query;
  if (r.scope === "all" || r.scope === "documents" || r.scope === "fulltext" || r.scope === "commands") out.scope = r.scope;
  return out;
}

const store = createStore<CommandPaletteState>("quire.palette.v1", normalize, () => ({ ...DEFAULTS }), { persist: false });

export function useCommandPalette(): CommandPaletteState {
  return store.use();
}

export function openPalette(initialQuery = ""): void {
  store.set({ open: true, query: initialQuery, scope: "all" });
  // Command palette opening closes other transient floating glass overlays first.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("quire:close-transient-overlays"));
}

export function closePalette(): void {
  const cur = store.get();
  store.set({ ...cur, open: false, query: "", scope: "all" });
}

export function togglePalette(): void {
  if (store.get().open) closePalette();
  else openPalette();
}

export function setPaletteQuery(query: string): void {
  store.set({ ...store.get(), query });
}

export function setPaletteScope(scope: PaletteScope): void {
  const cur = store.get();
  const order: PaletteScope[] = ["all", "documents", "fulltext", "commands"];
  const next = scope ?? order[(order.indexOf(cur.scope) + 1) % order.length];
  store.set({ ...cur, scope: next });
}