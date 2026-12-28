import TagDotBadge from "./TagDotBadge";
import type { LibraryTag } from "../services/contractM3";

/** M3-D library sidebar: one-level low-saturation tags with multi-select union (tagMatch="any"). */
export default function LibrarySidebar({
  tags, starredOnly, selectedTagIds, tagsExpanded, tagError, onToggleStarred, onToggleTag, onAddTag, onToggleExpanded,
}: {
  tags: LibraryTag[];
  starredOnly: boolean;
  selectedTagIds: number[];
  tagsExpanded: boolean;
  tagError?: string | null;
  onToggleStarred(): void;
  onToggleTag(tagId: number): void;
  onAddTag(name: string, color: string | null): void;
  onToggleExpanded(): void;
}) {
  return (
    <aside className="m3-lib-sidebar" aria-label="书库收藏与标签">
      <button type="button" className={`m3-lib-filter${starredOnly ? " is-active" : ""}`} aria-pressed={starredOnly} onClick={onToggleStarred}>
        <span className="m3-star-dot" aria-hidden="true">★</span> 收藏
      </button>
      <div className="m3-tag-section">
        <div className="m3-tag-head">
          <span>标签</span>
          <button type="button" onClick={onToggleExpanded} aria-label="管理标签">{tagsExpanded ? "收起" : "管理"}</button>
        </div>
        <div role="group" aria-label="按标签筛选（多选并集）">
          {tags.map((t) => {
            const on = selectedTagIds.includes(t.id);
            return (
              <button key={t.id} type="button" className={`m3-tag-row${on ? " is-active" : ""}`} aria-pressed={on} onClick={() => onToggleTag(t.id)}>
                <TagDotBadge tag={t} count />
              </button>
            );
          })}
          {tags.length === 0 ? <p className="m3-tag-empty">还没有标签</p> : null}
        </div>
        {tagsExpanded ? (
          <form
            className="m3-tag-form"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const name = String(fd.get("name") ?? "").trim();
              const color = String(fd.get("color") ?? "slate");
              if (name) onAddTag(name, color);
              e.currentTarget.reset();
            }}
          >
            <input name="name" maxLength={24} placeholder="新标签名称" aria-label="新标签名称" />
            <select name="color" defaultValue="slate" aria-label="标签颜色">
              <option value="amber">琥珀</option><option value="mist">雾蓝</option><option value="sage">鼠尾草</option>
              <option value="lotus">莲粉</option><option value="slate">岩灰</option><option value="mauve">藕紫</option>
            </select>
            <button type="submit">新建</button>
            {tagError ? <span className="m3-tag-error" role="alert">{tagError}</span> : null}
          </form>
        ) : null}
      </div>
    </aside>
  );
}