//! 首页纯逻辑（不依赖 DOM，可单独测试）：3+5 分段、搜索、位置筛选、常用位置、最短区分目录。

import { type RecentEntry, canonicalPath, normalizeKind, samePath } from "./recent";

export interface LocationItem {
  dir: string;
  /** 侧栏显示名：目录最后 1–2 级（如「课程资料 / 操作系统」） */
  label: string;
}

export interface HomeSections {
  /** 当前可见范围（已按最近成功打开时间倒序） */
  visible: RecentEntry[];
  /** 上方续读卡（未搜索、未按位置筛选时取前 3 条） */
  continueCards: RecentEntry[];
  /** 下方列表（未筛选时为第 4 条起；筛选/搜索时即全部结果） */
  listRows: RecentEntry[];
  /** 是否处于搜索 / 位置筛选的结果视图（单一结果列表，不重复卡片） */
  browsing: boolean;
}

export function dirKey(dir: string): string {
  return dir.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

/** 目录路径拆成有效片段（去掉盘符「D:」与空段）。 */
export function dirSegments(dir: string): string[] {
  return dir
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^[a-zA-Z]:$/.test(s));
}

/** 侧栏常用位置的显示名：最后两级片段，用「 / 」连接。 */
export function locationLabel(dir: string): string {
  const segs = dirSegments(dir);
  if (segs.length === 0) return "根目录";
  return segs.slice(-2).join(" / ");
}

/** 从最近记录（按时间倒序）与收藏里提取去重目录，最多 3 项；没有真实记录就不显示任何预设目录。 */
export function deriveLocations(recent: RecentEntry[], favorites: { dir: string; at?: number }[] = [], limit = 3): LocationItem[] {
  const ordered = [...recent.map((r) => r.dir), ...favorites.map((f) => f.dir)].filter((d) => typeof d === "string" && d.trim().length > 0);
  const seen = new Set<string>();
  const out: LocationItem[] = [];
  for (const dir of ordered) {
    const k = dirKey(dir);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ dir, label: locationLabel(dir) });
    if (out.length >= limit) break;
  }
  return out;
}

export interface HomeQuery {
  query: string;
  location: string | null;
  favoritesOnly: boolean;
  /** 收藏路径（仅 favoritesOnly 时用于过滤） */
  favoritePaths?: string[];
}

export function matchesQuery(entry: RecentEntry, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const name = entry.name.toLowerCase();
  const dir = entry.dir.toLowerCase();
  const kind = normalizeKind(entry.kind).toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return name.includes(q) || dir.includes(q) || kind.includes(q) || (ext.length > 0 && ext.includes(q));
}

export function filterEntries(recent: RecentEntry[], q: HomeQuery): RecentEntry[] {
  const favSet = new Set((q.favoritePaths ?? []).map((p) => canonicalPath(p)));
  return recent.filter((e) => {
    if (q.favoritesOnly && !favSet.has(canonicalPath(e.path))) return false;
    if (q.location && dirKey(e.dir) !== dirKey(q.location)) return false;
    return matchesQuery(e, q.query);
  });
}

/**
 * 首页分段：
 * - 无搜索、无位置筛选、非收藏页：3 张续读卡 + 其余进入最近列表（7–8 条时即 3+5）；
 *   1–3 条时只有卡片、隐藏空段；0 条为空态。
 * - 搜索 / 位置筛选 / 收藏页：单一结果列表（不重复卡片）。
 */
export function buildHomeSections(recent: RecentEntry[], q: HomeQuery): HomeSections {
  const sorted = [...recent].sort((a, b) => b.at - a.at);
  // 去重（同一路径只留一条），保持倒序
  const seen = new Set<string>();
  const unique: RecentEntry[] = [];
  for (const e of sorted) {
    const k = canonicalPath(e.path);
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(e);
  }
  const browsing = q.query.trim().length > 0 || q.location !== null || q.favoritesOnly;
  const visible = filterEntries(unique, q);
  if (browsing) {
    return { visible, continueCards: [], listRows: visible, browsing: true };
  }
  const continueCards = visible.slice(0, 3);
  const listRows = visible.slice(3);
  return { visible, continueCards, listRows, browsing: false };
}

export interface DisplayEntryLike {
  path: string;
  name: string;
  dir: string;
}

/**
 * 父目录展示：默认取最后两级片段；若同批中有同名文件，自动加长保留片段直到能区分（最多完整路径）。
 * 返回 { text, changed }；悬停仍展示完整路径。
 */
export function displayLocation(entry: DisplayEntryLike, all: DisplayEntryLike[]): string {
  const segs = dirSegments(entry.dir);
  if (segs.length === 0) return "根目录";
  const clashes = all.filter((o) => !samePath(o.path, entry.path) && o.name.toLowerCase() === entry.name.toLowerCase() && dirKey(o.dir) !== dirKey(entry.dir));
  if (clashes.length === 0) return segs.slice(-2).join(" / ");
  for (let n = 2; n <= segs.length; n++) {
    const candidate: string[] = segs.slice(-n);
    const mine = candidate.join(" / ").toLowerCase();
    const distinct = clashes.every((o) => {
      const other = dirSegments(o.dir).slice(-n).join(" / ").toLowerCase();
      return other !== mine;
    });
    if (distinct) return candidate.join(" / ");
  }
  return entry.dir;
}

/** 扩展名（小写，不含点）。 */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export { canonicalPath as pathKey };