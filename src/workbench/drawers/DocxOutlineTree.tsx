import { useMemo, useRef, useState } from "react";
import type { OutlineItemM2 } from "../../services/contractM2";
import { IconChevronDown, IconChevronRight } from "../../components/icons";

interface Row {
  key: string;
  item: OutlineItemM2;
  depth: number;
  hasChildren: boolean;
}

/** M2 DOCX outline: H1–H4 tree with expand/collapse, ↑↓ move, Enter jump. */
export default function DocxOutlineTree({
  items,
  activeKey,
  onSelect,
}: {
  items: OutlineItemM2[];
  activeKey?: string | null;
  onSelect(item: OutlineItemM2): void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (nodes: OutlineItemM2[], depth: number, prefix: string) => {
      nodes.forEach((item, i) => {
        if (item.level < 1 || item.level > 4) return;
        const key = `${prefix}/${i}:${item.title}`;
        const kids = item.children.filter((c) => c.level <= 4);
        out.push({ key, item, depth, hasChildren: kids.length > 0 });
        if (kids.length > 0 && !collapsed.has(key)) walk(item.children, depth + 1, key);
      });
    };
    walk(items, 0, "");
    return out;
  }, [items, collapsed]);

  if (rows.length === 0) return <div className="wb-drawer-empty">此文档没有 H1–H4 标题结构</div>;

  const focusRow = (index: number) => {
    const btns = listRef.current?.querySelectorAll<HTMLButtonElement>(".docx-outline-row");
    btns?.[Math.max(0, Math.min(btns.length - 1, index))]?.focus();
  };

  return (
    <div
      className="docx-outline"
      role="tree"
      aria-label="文档标题大纲"
      ref={listRef}
      onKeyDown={(e) => {
        const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(".docx-outline-row") ?? []);
        const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") {
          e.preventDefault();
          focusRow(cur + 1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          focusRow(cur - 1);
        } else if (e.key === "Home") {
          e.preventDefault();
          focusRow(0);
        } else if (e.key === "End") {
          e.preventDefault();
          focusRow(buttons.length - 1);
        }
      }}
    >
      {rows.map((row) => {
        const isOpen = !collapsed.has(row.key);
        const active = activeKey === row.key;
        return (
          <div
            key={row.key}
            className={`docx-outline-item level-${row.item.level}${active ? " is-active" : ""}`}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            role="treeitem"
            aria-expanded={row.hasChildren ? isOpen : undefined}
          >
            {row.hasChildren ? (
              <button
                type="button"
                className="docx-outline-caret"
                tabIndex={-1}
                aria-label={isOpen ? "折叠" : "展开"}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(row.key)) next.delete(row.key);
                    else next.add(row.key);
                    return next;
                  })
                }
              >
                {isOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
              </button>
            ) : (
              <span className="docx-outline-caret" aria-hidden="true" />
            )}
            <button
              type="button"
              className="docx-outline-row"
              title={row.item.title}
              onClick={() => onSelect(row.item)}
            >
              <span className="docx-outline-h">H{row.item.level}</span>
              <span className="docx-outline-title">{row.item.title}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}