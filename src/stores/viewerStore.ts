import { createStore } from "../lib/store";
import type { SearchHit } from "../viewers/adapter";

export type ViewMode = "continuous" | "single" | "double";
export type FitRequest = "custom" | "fit-width" | "fit-page";

export interface TabViewState {
  page: number | null;
  pageCount: number | null;
  zoom: number;
  fit: FitRequest;
  rotation: 0 | 90 | 180 | 270;
  viewMode: ViewMode;
  jumpNonce: number;
  jumpPage: number | null;
  searchOpen: boolean;
  searchQuery: string;
  searchHits: SearchHit[];
  searchIndex: number;
  searchPartial: boolean;
  generation: number;
}

const EMPTY: TabViewState = {
  page: null,
  pageCount: null,
  zoom: 1,
  fit: "fit-width",
  rotation: 0,
  viewMode: "continuous",
  jumpNonce: 0,
  jumpPage: null,
  searchOpen: false,
  searchQuery: "",
  searchHits: [],
  searchIndex: 0,
  searchPartial: false,
  generation: 0,
};

const stateStore = createStore<Record<string, TabViewState>>(
  "quire.viewer.v1",
  (raw) => (raw && typeof raw === "object" ? (raw as Record<string, TabViewState>) : {}),
  () => ({}),
  { persist: false },
);

export function ensureTab(tabId: string, init?: Partial<TabViewState>): TabViewState {
  const map = stateStore.get();
  const cur = map[tabId];
  const next = { ...EMPTY, ...cur, ...init };
  if (!cur || JSON.stringify(cur) !== JSON.stringify(next)) {
    stateStore.set({ ...map, [tabId]: next });
  }
  return next;
}

export function getTab(tabId: string): TabViewState {
  return stateStore.get()[tabId] ?? EMPTY;
}

export function patchTab(tabId: string, p: Partial<TabViewState>): void {
  const map = stateStore.get();
  const cur = map[tabId] ?? EMPTY;
  stateStore.set({ ...map, [tabId]: { ...cur, ...p } });
}

export function removeTab(tabId: string): void {
  const map = { ...stateStore.get() };
  if (!(tabId in map)) return;
  delete map[tabId];
  stateStore.set(map);
}

export const viewerStore = {
  ensure: ensureTab,
  get: getTab,
  patch: patchTab,
  remove: removeTab,
  subscribe: stateStore.subscribe,
};

export function useTabView(tabId: string | null): TabViewState {
  const map = stateStore.use();
  return (tabId && map[tabId]) || EMPTY;
}

export function requestJump(tabId: string, page: number): void {
  const cur = getTab(tabId);
  patchTab(tabId, { jumpPage: page, jumpNonce: cur.jumpNonce + 1, page });
}

export function setPage(tabId: string, page: number): void {
  const cur = getTab(tabId);
  if (cur.page !== page) patchTab(tabId, { page });
}

export function setSearch(tabId: string, p: Partial<Pick<TabViewState, "searchOpen" | "searchQuery" | "searchHits" | "searchIndex" | "searchPartial">>): void {
  patchTab(tabId, p);
}

export function setGeneration(tabId: string, generation: number): void {
  patchTab(tabId, { generation });
}