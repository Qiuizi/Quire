//! 最近打开记录与阅读进度的纯逻辑（不依赖 DOM，可单独测试）。

export interface RecentEntry {
  path: string;
  name: string;
  kind: string;
  size: number;
  at: number;
  /** 父目录（用来说明同名文件来自哪里）。 */
  dir: string;
  /** 上次读到的位置，如「第 5 / 5 页」「读至 42%」。 */
  position?: string;
}

/**
 * 日夜主题版（0.2.0）：最近历史上限由 6 提到 8（3 张续读卡 + 最多 5 条最近列表）。
 * 仍使用 quire.recent.v1 原键与字段，旧版 6 条记录读取后原样保留 6 条，新增成功打开才增长到 8。
 */
export const MAX_RECENT = 8;

export function splitPath(path: string): { dir: string; name: string } {
  const norm = path.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  if (idx < 0) return { dir: "", name: norm };
  return { dir: norm.slice(0, idx), name: norm.slice(idx + 1) };
}

/** Q02：旧记录里的 markdown / text 迁移为 md / txt。 */
export function normalizeKind(raw: unknown): string {
  const k = String(raw ?? "").trim().toLowerCase();
  if (k === "markdown" || k === "mdown" || k === "mkd") return "md";
  if (k === "text") return "txt";
  return k || "unknown";
}

export function normalizeRecent(raw: unknown): RecentEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const path = typeof r.path === "string" ? r.path : "";
    if (!path) continue;
    const sp = splitPath(path);
    const name = typeof r.name === "string" && r.name ? r.name : sp.name;
    const entry: RecentEntry = {
      path,
      name,
      kind: normalizeKind(r.kind),
      size: typeof r.size === "number" && Number.isFinite(r.size) ? r.size : 0,
      at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : 0,
      dir: typeof r.dir === "string" && r.dir ? r.dir : sp.dir,
      position: typeof r.position === "string" && r.position ? r.position : undefined,
    };
    // 同一路径只保留最新一条
    const idx = out.findIndex((x) => samePath(x.path, path));
    if (idx >= 0) {
      if (out[idx].at >= entry.at) continue;
      out.splice(idx, 1);
    }
    out.push(entry);
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, MAX_RECENT);
}

/** 路径比较键：去尾部分隔符、斜杠统一为反斜杠、忽略大小写（Windows 语义）。 */
export function canonicalPath(p: string): string {
  return p.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

export function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}

/** Companion notes default to `{stem}-笔记.md` (or a bound manual note ending in 笔记.md). */
export function isCompanionNotePath(path: string): boolean {
  const name = splitPath(path).name;
  return /笔记(?:\s*\(\d+\))?\.md$/i.test(name);
}

/** 只有内容成功呈现后才会调用：把这份文档提到最近列表最前面。 */
export function recordRecent(
  list: RecentEntry[],
  info: { path: string; name: string; kind: string; size: number },
  now: number,
): RecentEntry[] {
  const sp = splitPath(info.path);
  const prev = list.find((r) => samePath(r.path, info.path));
  const next: RecentEntry[] = [
    {
      path: info.path,
      name: info.name || sp.name,
      kind: normalizeKind(info.kind),
      size: info.size,
      at: now,
      dir: sp.dir,
      position: prev?.position,
    },
    ...list.filter((r) => !samePath(r.path, info.path)),
  ];
  return next.slice(0, MAX_RECENT);
}

export function removeRecent(list: RecentEntry[], path: string): RecentEntry[] {
  return list.filter((r) => !samePath(r.path, path));
}

export function updateRecentPosition(
  list: RecentEntry[],
  path: string,
  position: string,
): RecentEntry[] {
  let changed = false;
  const next = list.map((r) => {
    if (!samePath(r.path, path) || r.position === position) return r;
    changed = true;
    return { ...r, position };
  });
  return changed ? next : list;
}

export function formatTime(ts: number, now: number): string {
  if (!ts) return "";
  const diff = now - ts;
  if (diff >= 0 && diff < 45_000) return "刚刚";
  if (diff >= 0 && diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟前`;
  const d = new Date(ts);
  const today = new Date(now);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const dStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((dayStart - dStart) / 86_400_000);
  if (dayDiff === 0) return `今天 ${hh}:${mm}`;
  if (dayDiff === 1) return `昨天 ${hh}:${mm}`;
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return d.getFullYear() === today.getFullYear() ? md : `${d.getFullYear()} 年 ${md}`;
}