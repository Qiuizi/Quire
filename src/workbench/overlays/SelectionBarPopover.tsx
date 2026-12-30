import { useState, type CSSProperties, type Ref } from "react";
import type { HighlightColor } from "../../viewers/adapter";
import { IconCheck, IconCopy, IconNote, IconSearch, IconTrash } from "../../components/icons";
import { HIGHLIGHT_PALETTE } from "./selectionFloating";

export interface SelectionBarPopoverProps {
  mode: "create" | "echo";
  currentColor?: HighlightColor;
  /** Echo state: current annotation kind (highlight or strikeout). */
  currentKind?: "highlight" | "strikeout" | string;
  flash?: "copy" | "note" | null;
  busy?: boolean;
  style: CSSProperties;
  barRef: Ref<HTMLDivElement>;
  onColor(color: HighlightColor): void;
  onStrikeout?: () => void;
  onNote(): void;
  onCopy(): void;
  onQuote?: () => void;
  onSearch?: () => void;
  onDelete?: () => void;
  onLink?: () => void;
}

/**
 * M3-A liquid-glass single-row selection bar:
 * 4 color dots | strikeout | note | copy | quote-to-note | ⋯ (search / delete).
 */
export default function SelectionBarPopover(props: SelectionBarPopoverProps) {
  const {
    mode, currentColor, currentKind, flash, busy, style, barRef,
    onColor, onStrikeout, onNote, onCopy, onQuote, onSearch, onDelete, onLink,
  } = props;
  const [moreOpen, setMoreOpen] = useState(false);
  const isStrike = mode === "echo" && currentKind === "strikeout";
  return (
    <div
      ref={barRef}
      className="wb-sel-toolbar glass"
      style={style}
      role="toolbar"
      aria-label={mode === "create" ? "选区操作" : "批注操作"}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="wb-sel-dots" role="group" aria-label="高亮颜色">
        {HIGHLIGHT_PALETTE.map((c) => {
          const active = mode === "echo" && currentColor === c.id && !isStrike;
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
      {onStrikeout ? (
        <button
          type="button"
          className={`wb-sel-btn${isStrike ? " is-active" : ""}`}
          title={isStrike ? "切换为高亮" : "删除线"}
          aria-label="删除线"
          aria-pressed={isStrike}
          disabled={busy}
          onClick={onStrikeout}
        >
          <span className="wb-sel-strike-glyph" aria-hidden="true">S</span>
        </button>
      ) : null}
      <button type="button" className="wb-sel-btn" title={mode === "create" ? "批注" : "编辑批注"} aria-label={mode === "create" ? "批注" : "编辑批注"} disabled={busy} onClick={onNote}>
        {flash === "note" ? <IconCheck size={15} /> : <IconNote size={15} />}
      </button>
      <button type="button" className="wb-sel-btn" title={mode === "create" ? "复制" : "复制摘录"} aria-label="复制" onClick={onCopy}>
        {flash === "copy" ? <span className="wb-sel-check"><IconCheck size={15} /></span> : <IconCopy size={15} />}
      </button>
      {onLink && mode === "create" ? (
        <button type="button" className="wb-sel-btn" title="插入/编辑链接" aria-label="链接" disabled={busy} onClick={onLink}>链接</button>
      ) : null}
      {onQuote ? (
        <button type="button" className="wb-sel-btn" title="引用到右侧笔记" aria-label="引用到右侧笔记" disabled={busy} onClick={onQuote}>
          <span className="wb-sel-quote-glyph" aria-hidden="true">❝</span>
        </button>
      ) : null}
      <div className="wb-sel-more-wrap">
        <button
          type="button"
          className="wb-sel-btn"
          title="更多"
          aria-label="更多"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          <span aria-hidden="true">⋯</span>
        </button>
        {moreOpen ? (
          <div className="wb-sel-menu glass" role="menu">
            {mode === "create" && onSearch ? (
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onSearch(); }}>
                <IconSearch size={13} /> 搜索
              </button>
            ) : null}
            {mode === "echo" && onDelete ? (
              <button type="button" role="menuitem" className="is-danger" disabled={busy} onClick={() => { setMoreOpen(false); onDelete(); }}>
                <IconTrash size={13} /> 删除
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
