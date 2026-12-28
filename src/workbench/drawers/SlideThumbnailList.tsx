import { useRef } from "react";
import type { SlideItemM2 } from "../../services/contractM2";

/** M2 PPTX left-drawer slide list: vertical 16:9 tiles, page badge + title + notes preview, ↑↓ Enter. */
export default function SlideThumbnailList({
  slides,
  activeIndex0,
  onSelect,
}: {
  slides: SlideItemM2[];
  activeIndex0: number | null;
  onSelect(index0: number): void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  if (slides.length === 0) return <div className="wb-drawer-empty">这份演示文稿没有可显示的幻灯片</div>;

  return (
    <div
      className="slide-thumb-list"
      role="listbox"
      aria-label="幻灯片列表"
      ref={listRef}
      onKeyDown={(e) => {
        const btns = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(".slide-thumb-item") ?? []);
        const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") {
          e.preventDefault();
          btns[Math.min(btns.length - 1, cur + 1)]?.focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          btns[Math.max(0, cur - 1)]?.focus();
        }
      }}
    >
      {slides.map((s) => {
        const active = activeIndex0 != null && s.index - 1 === activeIndex0;
        return (
          <button
            key={s.index}
            type="button"
            role="option"
            aria-selected={active}
            className={`slide-thumb-item${active ? " is-active" : ""}`}
            title={s.title || `幻灯片 ${s.index}`}
            onClick={() => onSelect(s.index - 1)}
          >
            <span className="slide-thumb-plate">
              <span className="slide-thumb-num">{s.index}</span>
              <span className="slide-thumb-title">{s.title || "（无标题）"}</span>
              {s.notesPreview ? <span className="slide-thumb-notes">{s.notesPreview}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}