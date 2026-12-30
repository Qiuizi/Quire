import { useMemo } from "react";
import { useFavorites } from "../lib/favorites";
import { canonicalPath, samePath, type RecentEntry } from "../lib/recent";
import { canonicalKind } from "../lib/kind";
import { ipcM3 } from "../services/ipcM3";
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

const KNOWN_KINDS = new Set(["pdf", "docx", "pptx", "xlsx", "epub", "csv", "image", "html", "markdown", "text", "code"]);

/** Resolve stale/legacy backend kinds (unknown/text for an xlsx, image, pptx, code file) from the real file extension. */
export function effectiveLibraryKind(kind: string, path?: string): string {
  const k = canonicalKind(kind);
  const fileName = path ? path.split(/[\\/]/).pop() ?? "" : "";
  const ext = fileName.includes(".") ? fileName.split(".").pop()!.toLowerCase() : "";
  const ek = ext ? canonicalKind(ext) : "unknown";
  if (KNOWN_KINDS.has(ek) && (k === "unknown" || k === "text" || k === "code")) {
    return ek;
  }
  if (KNOWN_KINDS.has(ek) && ek !== "text" && ek !== "code" && (k === "unknown" || k === "text")) return ek;
  return k;
}

export function libraryKindMatches(kind: string, target: string, path?: string): boolean {
  const raw = String(kind ?? "").toLowerCase();
  const effective = path ? effectiveLibraryKind(kind, path) : canonicalKind(kind);
  const k = effective;
  const t = canonicalKind(target);
  if (t === "code") return k === "code" || CODE_KIND_TOKENS.has(k) || CODE_KIND_TOKENS.has(raw);
  if (t === "csv") return k === "csv";
  return k === t;
}

/** Merge backend truth items with locally known recent/tab items (dedup by canonical path, effective kind by extension). */
export function mergeLibraryItems(truth: LibraryItem[], local: LibraryItem[], openPaths?: Set<string>): LibraryItem[] {
  const map = new Map<string, LibraryItem>();
  const put = (it: LibraryItem) => {
    const key = canonicalPath(it.path);
    const kind = effectiveLibraryKind(it.kind, it.path);
    const open = openPaths ? openPaths.has(key) : it.open;
    const cur = map.get(key);
    if (!cur) {
      map.set(key, { ...it, kind, open, favorite: Boolean(it.favorite || it.starred), starred: it.starred ?? it.favorite });
      return;
    }
    cur.at = Math.max(cur.at, it.at);
    cur.size = Math.max(cur.size || 0, it.size || 0);
    cur.name = cur.name || it.name;
    if (!cur.dir && it.dir) cur.dir = it.dir;
    if (it.docKey) cur.docKey = it.docKey;
    if (it.tags && it.tags.length) cur.tags = it.tags;
    cur.starred = Boolean(cur.starred || it.starred);
    cur.favorite = Boolean(cur.favorite || it.favorite || cur.starred);
    cur.open = open;
    if (it.at >= cur.at) cur.kind = kind;
  };
  for (const it of truth) put(it);
  for (const it of local) put(it);
  return [...map.values()].sort((a, b) => b.at - a.at);
}

/** Fetch every page of the truth library (without kind filtering, which is done locally via effective kind). */
export async function fetchAllTruthLibraryItems(): Promise<LibraryItem[]> {
  const out: BackendLibraryItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const res = await ipcM3.libraryList(undefined, "lastOpened", 200, cursor);
    out.push(...res.items);
    if (!res.nextCursor || res.nextCursor === cursor) break;
    cursor = res.nextCursor;
  }
  const opened = new Set<string>();
  return out.map((it) => libraryItemFromBackend(it, opened));
}

/** M3 truth library items share the same view model as recent/favorites-derived items. */
export function libraryItemFromBackend(item: BackendLibraryItem, openPaths?: Set<string>): LibraryItem {
  const parsed = item.lastOpenedAt ? Date.parse(item.lastOpenedAt) : 0;
  const name = item.title || item.path.split(/[\\/]/).pop() || item.path;
  const dir = dirOf(item.path);
  return {
    path: item.path,
    name,
    kind: effectiveLibraryKind(item.kind, item.path),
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
    if (k === "image") return "图片";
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
    if (cat === "recent") return recentPaths ? recentPaths.has(canonicalPath(it.path)) : it.at > 0;
    if (cat.startsWith("kind:")) return libraryKindMatches(it.kind, cat.slice(5), it.path);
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
