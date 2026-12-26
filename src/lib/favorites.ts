//! 收藏：独立的本地文件引用（整份文件），与最近历史、阅读进度、书签互不影响。
//! 存储键 quire.favorites.v1；不复制正文，不扫描磁盘。

import { createStore, type Store } from "./store";
import { normalizeKind, samePath, splitPath } from "./recent";

export interface FavoriteEntry {
  path: string;
  name: string;
  kind: string;
  size: number;
  /** 添加收藏时所在的父目录（仅用于展示；丢失后可由 path 重算） */
  dir: string;
  at: number;
}

export const FAVORITES_KEY = "quire.favorites.v1";
const MAX_FAVORITES = 200;

export function normalizeFavorites(raw: unknown): FavoriteEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: FavoriteEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const path = typeof r.path === "string" ? r.path.trim() : "";
    if (!path) continue;
    const sp = splitPath(path);
    const entry: FavoriteEntry = {
      path,
      name: typeof r.name === "string" && r.name ? r.name : sp.name,
      kind: normalizeKind(r.kind),
      size: typeof r.size === "number" && Number.isFinite(r.size) ? r.size : 0,
      dir: typeof r.dir === "string" && r.dir ? r.dir : sp.dir,
      at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : 0,
    };
    const idx = out.findIndex((x) => samePath(x.path, path));
    if (idx >= 0) {
      if (out[idx].at >= entry.at) continue;
      out.splice(idx, 1);
    }
    out.push(entry);
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, MAX_FAVORITES);
}

export const favoritesStore: Store<FavoriteEntry[]> = createStore<FavoriteEntry[]>(
  FAVORITES_KEY,
  normalizeFavorites,
  () => [],
);

export function useFavorites(): FavoriteEntry[] {
  return favoritesStore.use();
}

export function isFavorite(path: string): boolean {
  return favoritesStore.get().some((f) => samePath(f.path, path));
}

export function addFavorite(info: { path: string; name: string; kind: string; size?: number; dir?: string }): void {
  if (!info.path) return;
  const sp = splitPath(info.path);
  const entry: FavoriteEntry = {
    path: info.path,
    name: info.name || sp.name,
    kind: normalizeKind(info.kind),
    size: info.size ?? 0,
    dir: info.dir ?? sp.dir,
    at: Date.now(),
  };
  favoritesStore.set([entry, ...favoritesStore.get().filter((f) => !samePath(f.path, info.path))]);
}

export function removeFavorite(path: string): void {
  const cur = favoritesStore.get();
  const next = cur.filter((f) => !samePath(f.path, path));
  if (next.length !== cur.length) favoritesStore.set(next);
}

/** 加星 / 取消：不改变最近历史排序。返回操作后是否已收藏。 */
export function toggleFavorite(info: { path: string; name: string; kind: string; size?: number; dir?: string }): boolean {
  if (isFavorite(info.path)) {
    removeFavorite(info.path);
    return false;
  }
  addFavorite(info);
  return true;
}