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
  if (typeof r.category === "string" && r.category) {
    const legacy: Record<string, string> = { "kind:md": "kind:markdown", "kind:txt": "kind:text" };
    out.category = (legacy[r.category] ?? r.category) as LibraryCategory;
  }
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

/* ------------------------------ M3-D library upgrade ------------------------------ */
export interface M3LibraryState {
  starredOnly: boolean;
  selectedTagIds: number[];
  tagMatch: "any" | "all";
  tagsExpanded: boolean;
}
const M3_INITIAL: M3LibraryState = { starredOnly: false, selectedTagIds: [], tagMatch: "any", tagsExpanded: false };
export const m3LibraryStore = createStore<M3LibraryState>("quire.library.m3.v1", (raw) => {
  if (!raw || typeof raw !== "object") return { ...M3_INITIAL };
  const r = raw as Partial<M3LibraryState>;
  return {
    starredOnly: Boolean(r.starredOnly),
    selectedTagIds: Array.isArray(r.selectedTagIds) ? r.selectedTagIds.filter((x): x is number => typeof x === "number") : [],
    tagMatch: r.tagMatch === "all" ? "all" : "any",
    tagsExpanded: Boolean(r.tagsExpanded),
  };
}, () => ({ ...M3_INITIAL }));
export function useM3Library(): M3LibraryState { return m3LibraryStore.use(); }
export function toggleM3Starred(): void { const c = m3LibraryStore.get(); m3LibraryStore.set({ ...c, starredOnly: !c.starredOnly }); }
export function toggleM3Tag(tagId: number): void {
  const c = m3LibraryStore.get();
  const selectedTagIds = c.selectedTagIds.includes(tagId) ? c.selectedTagIds.filter((x) => x !== tagId) : [...c.selectedTagIds, tagId];
  m3LibraryStore.set({ ...c, selectedTagIds });
}
export function setM3TagsExpanded(tagsExpanded: boolean): void { m3LibraryStore.set({ ...m3LibraryStore.get(), tagsExpanded }); }
export function buildM3Filter(state: M3LibraryState, query?: string, kinds?: string[]): import("../services/contractM3").LibraryFilter {
  return {
    ...(state.starredOnly ? { starred: true } : {}),
    ...(state.selectedTagIds.length ? { tagIds: state.selectedTagIds, tagMatch: "any" } : {}),
    ...(kinds?.length ? { kinds } : {}),
    ...(query?.trim() ? { query: query.trim() } : {}),
  };
}
