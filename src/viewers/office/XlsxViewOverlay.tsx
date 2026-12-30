import { useEffect, useMemo, useState } from "react";
import type { AdapterRuntime } from "../adapter";
import type { OfficeXlsxViewer } from "./useOfficeDocument";
import { isTauri } from "../../services/env";
import { ipcV040 } from "../../services/ipcV040";
import { colName, filterColumnValues, frozenDividers, parseRangeRef, selectionStats, visibleRows, formatStats, type XlsxFilterState, type XlsxViewInfo } from "../../services/contractV040";
import { getXlsxState, useXlsxModel, xlsxSelectCell } from "./xlsxEditModel";
import { useLayout } from "../../stores/layoutStore";

export default function XlsxViewOverlay({ tabId, adapter, viewer }: { tabId: string; adapter: AdapterRuntime; viewer: OfficeXlsxViewer | null }) {
  const m = useXlsxModel(tabId);
  const layout = useLayout();
  const [view, setView] = useState<XlsxViewInfo | null>(null);
  const [filter, setFilter] = useState<XlsxFilterState | null>(null);
  const [openCol, setOpenCol] = useState<number | null>(null);

  useEffect(() => {
    setFilter(null); setOpenCol(null);
    if (!isTauri) { setView({ sheetIndex: m.activeSheet, frozen: { rows: 1, cols: 0 }, autoFilter: true, autoFilterRef: "A1:C4" }); return; }
    let alive = true;
    void ipcV040.xlsxGetView(adapter.handle.docId, adapter.handle.rev, m.activeSheet).then((v) => { if (alive) setView(v); }).catch(() => { if (alive) setView(null); });
    return () => { alive = false; };
  }, [m.activeSheet, adapter.handle.docId, adapter.handle.rev]);

  useEffect(() => {
    const onJump = (ev: Event) => { const d = (ev as CustomEvent<{ sheetIndex: number; address: string }>).detail; if (d) xlsxSelectCell(tabId, d.sheetIndex, d.address, { scroll: true }); };
    window.addEventListener("quire:xlsx-jump", onJump);
    return () => window.removeEventListener("quire:xlsx-jump", onJump);
  }, [tabId]);
  const range = useMemo(() => parseRangeRef(view?.autoFilterRef ?? null), [view?.autoFilterRef]);
  const stats = useMemo(() => {
    const prefix = `${m.activeSheet}:`;
    const cells = Object.entries(m.changedCells)
      .filter(([key]) => key.startsWith(prefix))
      .map(([, c]) => ({ valueType: c.valueType, value: c.value, display: c.display, visible: true }));
    if (m.cell && !cells.some((c) => c.display === m.cell?.display && c.value === m.cell?.value)) {
      cells.push({ valueType: m.cell.valueType, value: m.cell.value, display: m.cell.display, visible: true });
    }
    return selectionStats(cells);
  }, [m.changedCells, m.activeSheet, m.cell]);

  if (!layout.rightOpen && !view) return null;
  if (!m.editing && !view) return null;

  const geom = (addr: string) => viewer?.getCellViewportRect?.(addr) ?? null;
  const frozen = view ? frozenDividers(view) : { rows: 0, cols: 0 };
  const canvas = viewer?.canvasElement;
  const cr = canvas?.getBoundingClientRect();

  return (
    <div className="xlsx-view-overlay" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 3 }}>
      {view && cr && frozen.rows > 0 ? (() => { const r = geom(`A${frozen.rows}`); return r ? <div className="xlsx-freeze-line-h" style={{ position: "absolute", left: r.x, top: r.y + r.height, width: cr.width, height: 1, background: "var(--border-strong, #9aa3b2)" }} /> : null; })() : null}
      {view && cr && frozen.cols > 0 ? (() => { const r = geom(`${colName(frozen.cols)}1`); return r ? <div className="xlsx-freeze-line-v" style={{ position: "absolute", left: r.x + r.width, top: r.y, width: 1, height: cr.height, background: "var(--border-strong, #9aa3b2)" }} /> : null; })() : null}
      {view?.autoFilter && range ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i).map((c) => {
        const r = geom(`${colName(c)}${range.r1}`);
        if (!r) return null;
        const rows = Object.values(m.changedCells).filter((x) => x.address.endsWith(String(range.r1 + 1))).map((x) => ({ [c]: x.display ?? "" }));
        const vals = filterColumnValues(rows, c).filter(Boolean);
        const active = filter?.column === c;
        return (
          <div key={c} style={{ position: "absolute", left: r.x + r.width - 22, top: r.y + 2, pointerEvents: "auto" }}>
            <button type="button" className={`xlsx-filter-btn${active ? " is-active" : ""}`} aria-label={`筛选 ${colName(c)}`} onClick={() => setOpenCol(openCol === c ? null : c)}>▾</button>
            {openCol === c ? (
              <div className="xlsx-filter-popover" role="dialog" aria-label="筛选" style={{ position: "absolute", top: r.height + 2, right: 0, background: "var(--surface-raised, #fff)", border: "1px solid var(--border, #d5d9e2)", borderRadius: 10, padding: 10, minWidth: 190 }}>
                <input className="xlsx-filter-contains" placeholder="文本包含…" value={filter?.column === c ? filter.contains : ""} onChange={(e) => setFilter({ column: c, selected: filter?.column === c ? filter.selected : null, contains: e.target.value })} />
                <div className="xlsx-filter-values">{vals.map((v) => <label key={v}><input type="checkbox" checked={!filter || filter.column !== c || filter.selected === null || filter.selected.includes(v)} onChange={(e) => { const base = filter?.column === c ? filter.selected ?? vals : vals; const next = e.target.checked ? [...new Set([...base, v])] : base.filter((x) => x !== v); setFilter({ column: c, selected: next.length === vals.length ? null : next, contains: filter?.column === c ? filter.contains : "" }); }} />{v || "（空白）"}</label>)}</div>
                <button type="button" onClick={() => { setFilter(null); setOpenCol(null); }}>清除筛选</button>
                <button type="button" onClick={() => setOpenCol(null)}>完成</button>
              </div>
            ) : null}
          </div>
        );
      }) : null}
      <div className="xlsx-status-stats" role="status" style={{ position: "absolute", left: 12, bottom: 10, pointerEvents: "auto", fontSize: 12, padding: "4px 10px", borderRadius: 8, background: "var(--glass-bg, rgba(255,255,255,.8))" }}>{formatStats(stats)}</div>
    </div>
  );
}

