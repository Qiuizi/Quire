import { useRef } from "react";
import type { SheetInfoM2 } from "../../services/contractM2";
import { IconSheet, IconSnowflake } from "../../components/icons";

/** M2 XLSX left-drawer sheet list: visible sheets only, "N 行 × M 列", frozen badge, ↑↓ Enter. */
export default function SheetList({
  sheets,
  activeSheet,
  onSelect,
}: {
  sheets: SheetInfoM2[];
  activeSheet: string | null;
  onSelect(sheet: SheetInfoM2): void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const visible = sheets.filter((s) => !s.hidden);
  if (visible.length === 0) return <div className="wb-drawer-empty">没有可显示的工作表</div>;

  return (
    <div
      className="sheet-list"
      role="listbox"
      aria-label="工作表列表"
      ref={listRef}
      onKeyDown={(e) => {
        const btns = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(".sheet-row") ?? []);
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
      {visible.map((s) => {
        const active = activeSheet === s.name;
        const frozen = s.frozen && (s.frozen.rows > 0 || s.frozen.columns > 0);
        const frozenTip = frozen
          ? [
              s.frozen.rows > 0 ? `冻结前 ${s.frozen.rows} 行` : "",
              s.frozen.columns > 0 ? `冻结前 ${s.frozen.columns} 列` : "",
            ]
              .filter(Boolean)
              .join("、")
          : "";
        return (
          <button
            key={s.index}
            type="button"
            role="option"
            aria-selected={active}
            className={`sheet-row${active ? " is-active" : ""}`}
            title={frozen ? `${s.name} · ${frozenTip}` : s.name}
            onClick={() => onSelect(s)}
          >
            <span className="sheet-row-icon" aria-hidden="true">
              <IconSheet size={14} />
            </span>
            <span className="sheet-row-name">{s.name}</span>
            {frozen ? (
              <span className="sheet-row-frozen" title={frozenTip}>
                <IconSnowflake size={12} />
              </span>
            ) : null}
            <span className="sheet-row-meta">
              {s.rowCount} 行 × {s.columnCount} 列
            </span>
          </button>
        );
      })}
    </div>
  );
}