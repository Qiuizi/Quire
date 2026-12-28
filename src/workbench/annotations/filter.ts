//! Filter / sort / group state for M2 annotation inspector (remembered per docKey for the session).

import type { Annotation, HighlightColor } from "../../viewers/adapter";

export type AnnotationSort = "position" | "recent";

export interface AnnotationFilter {
  /** Empty array means "全部颜色". */
  colors: HighlightColor[];
  onlyNotes: boolean;
  sort: AnnotationSort;
}

const DEFAULTS: AnnotationFilter = { colors: [], onlyNotes: false, sort: "position" };
const memory = new Map<string, AnnotationFilter>();

export function getAnnotationFilter(docKey: string): AnnotationFilter {
  return memory.get(docKey) ?? DEFAULTS;
}

export function setAnnotationFilter(docKey: string, next: AnnotationFilter): void {
  memory.set(docKey, next);
}

export function matchesFilter(a: Annotation, f: AnnotationFilter): boolean {
  if (f.colors.length > 0 && !f.colors.includes(a.color as HighlightColor)) return false;
  if (f.onlyNotes && !(a.note && a.note.trim())) return false;
  return true;
}

export interface AnnotationGroup {
  key: string;
  title: string;
  items: Annotation[];
}

export function groupAnnotations(
  items: Annotation[],
  opts: { filter: AnnotationFilter; docKind: string },
): AnnotationGroup[] {
  const { filter, docKind } = opts;
  const filtered = items.filter((a) => matchesFilter(a, filter));
  if (filter.sort === "recent") {
    const sorted = [...filtered].sort((a, b) =>
      (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt),
    );
    return sorted.length ? [{ key: "recent", title: "最近修改", items: sorted }] : [];
  }
  const groups = new Map<string, AnnotationGroup>();
  const ordered = [...filtered].sort((a, b) => {
    const pa = a.page ?? Number.MAX_SAFE_INTEGER;
    const pb = b.page ?? Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return a.createdAt.localeCompare(b.createdAt);
  });
  for (const a of ordered) {
    let key = "flow";
    let title = "文中摘录";
    if (a.page != null) {
      key = `page:${a.page}`;
      title = docKind === "pptx" ? `幻灯片 ${a.page + 1}` : `第 ${a.page + 1} 页`;
    } else if (docKind === "docx") {
      key = "flow";
      title = "文中摘录";
    } else if (docKind === "epub") {
      const anchor = a.anchor as { kind?: string; spineIndex?: number; href?: string } | null;
      const idx = anchor && anchor.kind === "epub" && typeof anchor.spineIndex === "number" ? anchor.spineIndex : 0;
      key = `chapter:${idx}`;
      title = anchor?.href ? `章节 ${idx + 1}` : "章节摘录";
    } else if (docKind === "xlsx") {
      key = "flow";
      title = "单元格批注";
    }
    const g = groups.get(key);
    if (g) g.items.push(a);
    else groups.set(key, { key, title, items: [a] });
  }
  return [...groups.values()];
}

export function formatAnnotationTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}