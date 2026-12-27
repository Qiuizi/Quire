//! 书签：只针对文档内的位置（MD / TXT / PDF / DOCX / PPTX / XLSX），仅存本机，不写回原件。
//! 存储键 quire.bookmarks.v1：{ [pathKey]: Bookmark[] }，按文档顺序排列由读取方排序。

import { createStore, type Store } from "./store";
import { samePath } from "./recent";
import { normalizeCellAddress, normalizeFingerprint } from "./officePosition";

export interface BookmarkAnchor {
  /** Markdown：稳定的标题锚点 id */
  headingId?: string;
  /** 锚点标题的文本（用于展示与失效提示） */
  headingTitle?: string;
  /** Markdown / TXT：相对滚动比例 0..1（兜底与校验） */
  scrollFrac?: number;
  /** PDF / DOCX：零基页索引 */
  page?: number;
  /** PDF / DOCX：页内相对偏移 0..1 */
  pageFrac?: number;
  /** PPTX：零基幻灯片索引 */
  slide?: number;
  /** XLSX：工作表名（区分大小写，原样保存） */
  sheet?: string;
  /** XLSX：单元格地址（A1 形式，统一存大写） */
  cell?: string;
  /** 文档内容指纹：与当前文档指纹不一致时判定锚点失效（原文件被替换） */
  fingerprint?: string;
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
  if (typeof anchorRaw.page === "number" && Number.isFinite(anchorRaw.page) && anchorRaw.page >= 0) {
    anchor.page = Math.round(anchorRaw.page);
  }
  if (typeof anchorRaw.pageFrac === "number" && Number.isFinite(anchorRaw.pageFrac)) {
    anchor.pageFrac = Math.min(1, Math.max(0, anchorRaw.pageFrac));
  }
  if (typeof anchorRaw.slide === "number" && Number.isFinite(anchorRaw.slide) && anchorRaw.slide >= 0) {
    anchor.slide = Math.round(anchorRaw.slide);
  }
  if (typeof anchorRaw.sheet === "string" && anchorRaw.sheet.trim()) {
    anchor.sheet = anchorRaw.sheet.trim();
  }
  const cell = normalizeCellAddress(anchorRaw.cell as string | undefined);
  if (cell) anchor.cell = cell;
  const fingerprint = normalizeFingerprint(anchorRaw.fingerprint as string | undefined);
  if (fingerprint) anchor.fingerprint = fingerprint;
  if (
    anchor.headingId === undefined &&
    anchor.page === undefined &&
    anchor.scrollFrac === undefined &&
    anchor.slide === undefined &&
    anchor.sheet === undefined
  ) {
    return null;
  }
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

export type BookmarkSaveResult = Bookmark & { persisted: boolean };

export function addBookmark(path: string, input: { title: string; kind: string; anchor: BookmarkAnchor }): BookmarkSaveResult {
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
  return { ...bm, persisted: !bookmarksStore.status().dirty };
}

export function removeBookmark(path: string, id: string): boolean {
  const key = pathKey(path);
  const map = bookmarksStore.get();
  const list = map[key];
  if (!list) return !bookmarksStore.status().dirty;
  const next = list.filter((b) => b.id !== id);
  const copy = { ...map };
  if (next.length === 0) delete copy[key];
  else copy[key] = next;
  bookmarksStore.set(copy);
  return !bookmarksStore.status().dirty;
}

export function moveBookmark(path: string, id: string, anchor: BookmarkAnchor, title?: string): boolean {
  const key = pathKey(path);
  const map = bookmarksStore.get();
  const list = map[key];
  if (!list) return !bookmarksStore.status().dirty;
  const next = list.map((b) => (b.id === id ? { ...b, anchor, title: title ?? b.title } : b));
  bookmarksStore.set({ ...map, [key]: next });
  return !bookmarksStore.status().dirty;
}

/**
 * 找到与给定锚点“同一位置”的书签（用于工具栏图标再点一次即取消）。
 * `kind` 可选：传入 "pdf" 时按 pageFrac 0.12 容差比较；传入 "docx" 时同 page 即同一处。
 * 不传 kind 时保持旧行为（按 pageFrac 容差），兼容既有调用。
 */
export function findBookmarkAt(path: string, anchor: BookmarkAnchor, kind?: string): Bookmark | undefined {
  return bookmarksFor(path).find((b) => {
    if (anchor.headingId) return b.anchor.headingId === anchor.headingId;
    if (anchor.page !== undefined && b.anchor.page !== undefined) {
      if (kind === "pdf") {
        return b.anchor.page === anchor.page && Math.abs((b.anchor.pageFrac ?? 0) - (anchor.pageFrac ?? 0)) < 0.12;
      }
      if (kind === "docx") {
        return b.anchor.page === anchor.page;
      }
      // 未传 kind：保持旧行为（pageFrac 0.12 容差），兼容既有调用。
      return (
        b.anchor.page === anchor.page &&
        Math.abs((b.anchor.pageFrac ?? 0) - (anchor.pageFrac ?? 0)) < 0.12
      );
    }
    if (anchor.slide !== undefined && b.anchor.slide !== undefined) {
      return b.anchor.slide === anchor.slide;
    }
    if (anchor.sheet !== undefined && b.anchor.sheet !== undefined) {
      const aCell = normalizeCellAddress(anchor.cell);
      const bCell = normalizeCellAddress(b.anchor.cell);
      return b.anchor.sheet === anchor.sheet && aCell === bCell;
    }
    if (anchor.scrollFrac !== undefined && b.anchor.scrollFrac !== undefined) {
      return Math.abs(b.anchor.scrollFrac - anchor.scrollFrac) < 0.03;
    }
    return false;
  });
}

export { samePath };