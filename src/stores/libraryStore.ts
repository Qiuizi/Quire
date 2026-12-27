import { createStore } from "../lib/store";

export type LibrarySort = "recent" | "name" | "kind";
export type LibraryViewMode = "grid" | "list";
export type LibraryCategory = "all" | "recent" | "favorites" | "open" | `kind:${string}` | `folder:${string}`;

export interface LibraryState {
  query: string;
  sort: LibrarySort;
  viewMode: LibraryViewMode;
  category: LibraryCategory;
  selectedPath: string | null;
}

const DEFAULTS: LibraryState = {
  query: "",
  sort: "recent",
  viewMode: "grid",
  category: "all",
  selectedPath: null,
};

function normalize(raw: unknown): LibraryState {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.query === "string") out.query = r.query;
  if (r.sort === "recent" || r.sort === "name" || r.sort === "kind") out.sort = r.sort;
  if (r.viewMode === "grid" || r.viewMode === "list") out.viewMode = r.viewMode;
  if (typeof r.category === "string" && r.category) out.category = r.category as LibraryCategory;
  if (typeof r.selectedPath === "string" || r.selectedPath === null) out.selectedPath = r.selectedPath;
  return out;
}

export const libraryStore = createStore<LibraryState>("quire.library.v1", normalize, () => ({ ...DEFAULTS }));

export function useLibrary(): LibraryState {
  return libraryStore.use();
}

export function patchLibrary(p: Partial<LibraryState>): void {
  libraryStore.set(normalize({ ...libraryStore.get(), ...p }));
}

export function setLibraryQuery(query: string): void {
  patchLibrary({ query });
}

export function setLibrarySort(sort: LibrarySort): void {
  patchLibrary({ sort });
}

export function setLibraryViewMode(viewMode: LibraryViewMode): void {
  patchLibrary({ viewMode });
}

export function setLibraryCategory(category: LibraryCategory): void {
  patchLibrary({ category, selectedPath: null });
}

export function selectLibraryPath(selectedPath: string | null): void {
  patchLibrary({ selectedPath });
}