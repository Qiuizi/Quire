import { isLibraryTagColor, type LibraryTag, type LibraryTagColor } from "../services/contractM3";

/** 6px low-saturation tag dot; invalid colors fall back to slate, never rainbow blocks. */
export function tagColorOf(color: unknown): LibraryTagColor {
  return isLibraryTagColor(color) ? color : "slate";
}

export default function TagDotBadge({ tag, count = false }: { tag: Pick<LibraryTag, "name" | "color" | "docCount">; count?: boolean }) {
  const c = tagColorOf(tag.color);
  return (
    <span className={`m3-tag-badge tag-${c}`} title={`${tag.name} · ${tag.docCount} 篇`}>
      <span className="m3-tag-dot" aria-hidden="true" />
      <span className="m3-tag-name">{tag.name}</span>
      {count ? <span className="m3-tag-count">{tag.docCount}</span> : null}
    </span>
  );
}

/** Card shows at most 3 dots plus +N. */
export function tagOverflow(tags: LibraryTag[]): { visible: LibraryTag[]; extra: number } {
  return { visible: tags.slice(0, 3), extra: Math.max(0, tags.length - 3) };
}