import { useMemo } from "react";
import { useFavorites } from "../lib/favorites";
import { canonicalPath, samePath, type RecentEntry } from "../lib/recent";
import { canonicalKind } from "../lib/kind";
import { useLibrary, type LibraryCategory, type LibraryState } from "../stores/libraryStore";
import { useRecentEntries } from "../stores/recentStore";
import { useWorkspace, type TabRecord } from "../stores/workspaceStore";
import type { LibraryItem as BackendLibraryItem } from "../services/contractM3";

export interface LibraryItem {
  path: string;
  name: string;
  /** Legacy kind token used by recent/favorites/thumbnails: pdf | docx | pptx | xlsx | md | txt | ... */
  kind: string;
  size: number;
  dir: string;
  at: number;
  position?: string;
  favorite: boolean;
  open: boolean;
  /** M3 library truth fields (present when the item came from library_list). */
  docKey?: string;
  tags?: import("../services/contractM3").LibraryTag[];
  starred?: boolean;
}

const CODE_KIND_TOKENS = new Set([
  "code", "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "java", "kt", "c", "h", "cc", "cpp", "cxx",
  "cs", "rb", "php", "swift", "json", "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss", "sh", "bash",
  "zsh", "ps1", "sql", "lua", "vue",
]);

export function libraryKindMatches(kind: string, target: string): boolean {
  const raw = String(kind ?? "").toLowerCase();
  const k = canonicalKind(kind);
  const t = canonicalKind(target);
  if (t === "code") return k === "code" || CODE_KIND_TOKENS.has(raw);
  if (t === "csv") return k === "csv";
  return k === t;
}

/** M3 truth library items share the same view model as recent/favorites-derived items. */
export function libraryItemFromBackend(item: BackendLibraryItem, openPaths?: Set<string>): LibraryItem {
  const parsed = item.lastOpenedAt ? Date.parse(item.lastOpenedAt) : 0;
  const name = item.title || item.path.split(/[\\/]/).pop() || item.path;
  const dir = dirOf(item.path);
  return {
    path: item.path,
    name,
    kind: item.kind,
    size: 0,
    dir,
    at: Number.isFinite(parsed) ? parsed : 0,
    favorite: item.starred,
    open: openPaths ? openPaths.has(canonicalPath(item.path)) : false,
    docKey: item.docKey,
    tags: item.tags,
    starred: item.starred,
  };
}

function dirOf(path: string): string {
  const norm = path.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  return idx < 0 ? "" : norm.slice(0, idx);
}

export function buildLibraryItems(
  recent: RecentEntry[],
  favorites: Array<{ path: string; name: string; kind: string; size: number; dir: string; at: number }>,
  tabs: TabRecord[],
): LibraryItem[] {
  const favSet = new Set(favorites.map((f) => canonicalPath(f.path)));
  const openSet = new Set(tabs.map((t) => canonicalPath(t.path)));
  const map = new Map<string, LibraryItem>();
  const add = (it: Omit<LibraryItem, "favorite" | "open">) => {
    const key = canonicalPath(it.path);
    const cur = map.get(key);
    if (!cur) {
      map.set(key, { ...it, dir: it.dir || dirOf(it.path), favorite: favSet.has(key), open: openSet.has(key) });
      return;
    }
    if (it.at > cur.at) {
      cur.at = it.at;
      cur.name = it.name;
      cur.kind = it.kind;
      cur.size = it.size || cur.size;
    }
    if (!cur.position && it.position) cur.position = it.position;
  };
  for (const r of recent) add({ ...r });
  for (const f of favorites) add({ path: f.path, name: f.name, kind: f.kind, size: f.size, dir: f.dir, at: f.at });
  for (const t of tabs) {
    if (!t.handle && !t.path) continue;
    const name = t.name || t.path.split(/[\\/]/).pop() || t.path;
    const size = t.handle?.sizeBytes ?? t.sizeBytes ?? 0;
    add({ path: t.path, name, kind: t.legacyKind || "unknown", size, dir: dirOf(t.path), at: t.createdAt });
  }
  return [...map.values()].sort((a, b) => b.at - a.at);
}

export function useLibraryItems(): LibraryItem[] {
  const recent = useRecentEntries();
  const favorites = useFavorites();
  const ws = useWorkspace();
  return useMemo(() => buildLibraryItems(recent, favorites, ws.tabs), [recent, favorites, ws.tabs]);
}

export function categoryLabel(category: LibraryCategory): string {
  if (category === "all") return "全部文档";
  if (category === "recent") return "最近阅读";
  if (category === "favorites") return "收藏";
  if (category === "open") return "正在阅读";
  if (category.startsWith("folder:")) {
    const dir = category.slice(7);
    const parts = dir.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : dir || "根目录";
  }
  if (category.startsWith("kind:")) {
    const k = category.slice(5);
    if (k === "md" || k === "markdown") return "Markdown";
    if (k === "txt" || k === "text") return "纯文本";
    if (k === "epub") return "EPUB";
    if (k === "csv") return "CSV";
    if (k === "code") return "代码";
    return k.toUpperCase();
  }
  return "文档";
}

export function filterAndSortItems(
  items: LibraryItem[],
  state: Pick<LibraryState, "category" | "query" | "sort">,
  recentPaths?: Set<string>,
): LibraryItem[] {
  const q = state.query.trim().toLowerCase();
  const cat = state.category;
  let list = items.filter((it) => {
    if (cat === "favorites") return it.favorite;
    if (cat === "open") return it.open;
    if (cat === "recent") return recentPaths ? recentPaths.has(canonicalPath(it.path)) : true;
    if (cat.startsWith("kind:")) return libraryKindMatches(it.kind, cat.slice(5));
    if (cat.startsWith("folder:")) return samePath(it.dir, cat.slice(7));
    return true;
  });
  if (q) {
    list = list.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.dir.toLowerCase().includes(q) ||
        it.path.toLowerCase().includes(q),
    );
  }
  const sorted = [...list];
  if (state.sort === "name") {
    sorted.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  } else if (state.sort === "kind") {
    sorted.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, "zh-CN"));
  } else {
    sorted.sort((a, b) => b.at - a.at);
  }
  return sorted;
}

export function useFilteredLibraryItems(): { items: LibraryItem[]; state: LibraryState } {
  const all = useLibraryItems();
  const state = useLibrary();
  const recent = useRecentEntries();
  const recentPaths = useMemo(() => new Set(recent.map((r) => canonicalPath(r.path))), [recent]);
  const items = useMemo(
    () => filterAndSortItems(all, state, recentPaths),
    [all, state, recentPaths],
  );
  return { items, state };
}
