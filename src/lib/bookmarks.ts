//! 书签：只针对文档内的位置（MD / TXT / PDF），仅存本机，不写回原件。
//! 存储键 quire.bookmarks.v1：{ [pathKey]: Bookmark[] }，按文档顺序排列由读取方排序。

import { createStore, type Store } from "./store";
import { samePath } from "./recent";

export interface BookmarkAnchor {
  /** Markdown：稳定的标题锚点 id */
  headingId?: string;
  /** 锚点标题的文本（用于展示与失效提示） */
  headingTitle?: string;
  /** Markdown / TXT：相对滚动比例 0..1（兜底与校验） */
  scrollFrac?: number;
  /** PDF：零基页索引 */
  page?: number;
  /** PDF：页内相对偏移 0..1 */
  pageFrac?: number;
}

export interface Bookmark {
  id: string;
  /** 展示用标题，如「小结」「第 5 页」「读至 32%」 */
  title: string;
  kind: string;
  anchor: BookmarkAnchor;
  at: number;
}

export type BookmarkMap = Record<string, Bookmark[]>;

export const BOOKMARKS_KEY = "quire.bookmarks.v1";

export function pathKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

function normalizeBookmark(raw: unknown): Bookmark | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const anchorRaw = (r.anchor && typeof r.anchor === "object" ? r.anchor : {}) as Record<string, unknown>;
  const anchor: BookmarkAnchor = {};
  if (typeof anchorRaw.headingId === "string" && anchorRaw.headingId) anchor.headingId = anchorRaw.headingId;
  if (typeof anchorRaw.headingTitle === "string" && anchorRaw.headingTitle) anchor.headingTitle = anchorRaw.headingTitle;
  if (typeof anchorRaw.scrollFrac === "number" && Number.isFinite(anchorRaw.scrollFrac)) {
    anchor.scrollFrac = Math.min(1, Math.max(0, anchorRaw.scrollFrac));
  }
  if (typeof anchorRaw.page === "number" && Number.isFinite(anchorRaw.page)) {
    anchor.page = Math.max(0, Math.round(anchorRaw.page));
  }
  if (typeof anchorRaw.pageFrac === "number" && Number.isFinite(anchorRaw.pageFrac)) {
    anchor.pageFrac = Math.min(1, Math.max(0, anchorRaw.pageFrac));
  }
  if (anchor.headingId === undefined && anchor.page === undefined && anchor.scrollFrac === undefined) return null;
  const id = typeof r.id === "string" && r.id ? r.id : `bm-${Math.round(Number(r.at) || 0)}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    title: typeof r.title === "string" && r.title ? r.title : "书签",
    kind: typeof r.kind === "string" ? r.kind : "unknown",
    anchor,
    at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : 0,
  };
}

export function normalizeBookmarks(raw: unknown): BookmarkMap {
  const out: BookmarkMap = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    const list: Bookmark[] = [];
    for (const item of v) {
      const b = normalizeBookmark(item);
      if (!b) continue;
      if (list.some((x) => x.id === b.id)) continue;
      list.push(b);
    }
    if (list.length > 0) out[pathKey(k)] = list;
  }
  return out;
}

export const bookmarksStore: Store<BookmarkMap> = createStore<BookmarkMap>(
  BOOKMARKS_KEY,
  normalizeBookmarks,
  () => ({}),
);

export function bookmarksFor(path: string): Bookmark[] {
  return bookmarksStore.get()[pathKey(path)] ?? [];
}

export function useBookmarks(path: string): Bookmark[] {
  const map = bookmarksStore.use();
  return map[pathKey(path)] ?? EMPTY;
}
const EMPTY: Bookmark[] = [];

export function addBookmark(path: string, input: { title: string; kind: string; anchor: BookmarkAnchor }): Bookmark {
  const key = pathKey(path);
  const map = bookmarksStore.get();
  const list = map[key] ?? [];
  const at = Date.now();
  const bm: Bookmark = {
    id: `bm-${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title,
    kind: input.kind,
    anchor: input.anchor,
    at,
  };
  bookmarksStore.set({ ...map, [key]: [...list, bm] });
  return bm;
}

export function removeBookmark(path: string, id: string): void {
  const key = pathKey(path);
  const map = bookmarksStore.get();
  const list = map[key];
  if (!list) return;
  const next = list.filter((b) => b.id !== id);
  const copy = { ...map };
  if (next.length === 0) delete copy[key];
  else copy[key] = next;
  bookmarksStore.set(copy);
}

export function moveBookmark(path: string, id: string, anchor: BookmarkAnchor, title?: string): void {
  const key = pathKey(path);
  const map = bookmarksStore.get();
  const list = map[key];
  if (!list) return;
  const next = list.map((b) => (b.id === id ? { ...b, anchor, title: title ?? b.title } : b));
  bookmarksStore.set({ ...map, [key]: next });
}

/** 找到与给定锚点“同一位置”的书签（用于工具栏图标再点一次即取消）。 */
export function findBookmarkAt(path: string, anchor: BookmarkAnchor): Bookmark | undefined {
  return bookmarksFor(path).find((b) => {
    if (anchor.headingId) return b.anchor.headingId === anchor.headingId;
    if (anchor.page !== undefined && b.anchor.page !== undefined) {
      return b.anchor.page === anchor.page && Math.abs((b.anchor.pageFrac ?? 0) - (anchor.pageFrac ?? 0)) < 0.12;
    }
    if (anchor.scrollFrac !== undefined && b.anchor.scrollFrac !== undefined) {
      return Math.abs(b.anchor.scrollFrac - anchor.scrollFrac) < 0.03;
    }
    return false;
  });
}

export { samePath };