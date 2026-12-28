import type { CSSProperties, Ref } from "react";
import type { HighlightColor } from "../../viewers/adapter";
import { IconCheck, IconCopy, IconNote, IconSearch, IconTrash } from "../../components/icons";
import { HIGHLIGHT_PALETTE } from "./selectionFloating";

export interface SelectionBarPopoverProps {
  mode: "create" | "echo";
  currentColor?: HighlightColor;
  flash?: "copy" | "note" | null;
  busy?: boolean;
  style: CSSProperties;
  barRef: Ref<HTMLDivElement>;
  onColor(color: HighlightColor): void;
  onNote(): void;
  onCopy(): void;
  onSearch?: () => void;
  onDelete?: () => void;
}

/** M2 liquid-glass selection floating bar: 4 highlight dots + note / copy / search (or delete in echo mode). */
export default function SelectionBarPopover(props: SelectionBarPopoverProps) {
  const { mode, currentColor, flash, busy, style, barRef, onColor, onNote, onCopy, onSearch, onDelete } = props;
  return (
    <div
      ref={barRef}
      className="wb-sel-toolbar glass"
      style={style}
      role="toolbar"
      aria-label={mode === "create" ? "选区操作" : "高亮操作"}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="wb-sel-dots" role="group" aria-label="高亮颜色">
        {HIGHLIGHT_PALETTE.map((c) => {
          const active = mode === "echo" && currentColor === c.id;
          return (
            <button
              key={c.id}
              type="button"
              className={`wb-sel-dot dot-${c.id}${active ? " is-current" : ""}`}
              title={c.label}
              aria-label={c.label}
              aria-pressed={active}
              disabled={busy}
              onClick={() => onColor(c.id)}
            >
              <span className="wb-sel-dot-core" />
            </button>
          );
        })}
      </div>
      <span className="wb-sel-sep" aria-hidden="true" />
      <button type="button" className="wb-sel-btn" title={mode === "create" ? "批注" : "编辑批注"} aria-label={mode === "create" ? "批注" : "编辑批注"} disabled={busy} onClick={onNote}>
        {flash === "note" ? <IconCheck size={15} /> : <IconNote size={15} />}
      </button>
      <button type="button" className="wb-sel-btn" title={mode === "create" ? "复制" : "复制摘录"} aria-label="复制" onClick={onCopy}>
        {flash === "copy" ? <span className="wb-sel-check"><IconCheck size={15} /></span> : <IconCopy size={15} />}
      </button>
      {mode === "create" && onSearch ? (
        <button type="button" className="wb-sel-btn" title="在文档内搜索" aria-label="在文档内搜索" onClick={onSearch}>
          <IconSearch size={15} />
        </button>
      ) : null}
      {mode === "echo" && onDelete ? (
        <button type="button" className="wb-sel-btn is-danger" title="删除" aria-label="删除" disabled={busy} onClick={onDelete}>
          <IconTrash size={15} />
        </button>
      ) : null}
    </div>
  );
}