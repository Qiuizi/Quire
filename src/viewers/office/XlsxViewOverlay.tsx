import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import type { AdapterRuntime } from "../adapter";
import type { OfficeXlsxViewer } from "./useOfficeDocument";
import { isTauri } from "../../services/env";
import { ipcV040 } from "../../services/ipcV040";
import { ipcM2 } from "../../services/ipcM2";
import type { XlsxCellM2 } from "../../services/contractM2";
import { colName, frozenDividers, parseRangeRef, formatStats, type XlsxFilterState, type XlsxViewInfo } from "../../services/contractV040";
import { filterRowsFromChunk, filterValueList, hiddenRowNumbers, statsForCell, type FilterRow } from "./xlsxViewOverlayData";
import { useXlsxModel, xlsxSelectCell } from "./xlsxEditModel";
import { ensureRecalcSession, useRecalcState } from "./xlsxRecalcStore";
import { useLayout } from "../../stores/layoutStore";


export default function XlsxViewOverlay({ tabId, adapter, viewer }: { tabId: string; adapter: AdapterRuntime; viewer: OfficeXlsxViewer | null }) {
  const m = useXlsxModel(tabId);
  const rec = useRecalcState(tabId);
  const layout = useLayout();
  const [view, setView] = useState<XlsxViewInfo | null>(null);
  const [filter, setFilter] = useState<XlsxFilterState | null>(null);
  const [openCol, setOpenCol] = useState<number | null>(null);
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [filterRows, setFilterRows] = useState<FilterRow[]>([]);
  const [statCell, setStatCell] = useState<XlsxCellM2 | null>(null);
  const [tick, setTick] = useState(0);
  const sessionId = m.session?.sessionId ?? rec.sessionId;
  const range = useMemo(() => parseRangeRef(view?.autoFilterRef ?? null), [view?.autoFilterRef]);

  useEffect(() => {
    setFilter(null); setOpenCol(null); setFilterRows([]);
    if (!isTauri) { setView({ sheetIndex: m.activeSheet, frozen: { rows: 1, cols: 0 }, autoFilter: true, autoFilterRef: "A1:C4" }); return; }
    let alive = true;
    void ipcV040.xlsxGetView(adapter.handle.docId, adapter.handle.rev, m.activeSheet).then((v) => { if (alive) setView(v); }).catch(() => { if (alive) setView(null); });
    return () => { alive = false; };
  }, [m.activeSheet, adapter.handle.docId, adapter.handle.rev]);

  useEffect(() => {
    if (!isTauri || sessionId) return;
    void ensureRecalcSession(tabId, adapter.handle.docId, adapter.handle.rev);
  }, [tabId, sessionId, adapter.handle.docId, adapter.handle.rev]);

  useEffect(() => {
    const onJump = (ev: Event) => { const d = (ev as CustomEvent<{ sheetIndex: number; address: string }>).detail; if (d) xlsxSelectCell(tabId, d.sheetIndex, d.address, { scroll: true }); };
    window.addEventListener("quire:xlsx-jump", onJump);
    return () => window.removeEventListener("quire:xlsx-jump", onJump);
  }, [tabId]);

  /* Reload the full filter range from the live session (works in both read and edit modes). */
  useEffect(() => {
    let alive = true;
    if (!isTauri || !view?.autoFilter || !range || !sessionId) { setFilterRows([]); return; }
    const rowCount = Math.max(0, range.r2 - range.r1);
    const colCount = Math.max(0, range.c2 - range.c1 + 1);
    if (rowCount <= 0 || colCount <= 0) { setFilterRows([]); return; }
    void (async () => {
      try {
        const rowStart = range.r1; // header is 1-based row r1 -> data starts at 0-based row r1
        const colStart = range.c1 - 1;
        const rows: FilterRow[] = [];
        const chunkCols = Math.min(colCount, 26);
        const rowsPer = Math.max(1, Math.floor(20_000 / chunkCols));
        for (let r = 0; r < rowCount; r += rowsPer) {
          const rc = Math.min(rowsPer, rowCount - r);
          for (let c = 0; c < colCount; c += chunkCols) {
            const cc = Math.min(chunkCols, colCount - c);
            const win = await ipcM2.xlsxReadWindow(sessionId, m.activeSheet, rowStart + r, rc, colStart + c, cc);
            const chunk = filterRowsFromChunk(win.cells, range.r1 + 1 + r, range.c1 + c);
            for (let i = 0; i < chunk.length; i += 1) {
              const rowIdx = r + i;
              const target = rows[rowIdx] ?? (rows[rowIdx] = { row: range.r1 + 1 + rowIdx, values: {} });
              Object.assign(target.values, chunk[i].values);
            }
          }
        }
        for (let i = 0; i < rowCount; i += 1) {
          if (!rows[i]) rows[i] = { row: range.r1 + 1 + i, values: {} };
        }
        if (alive) setFilterRows(rows.filter(Boolean));
      } catch {
        if (alive) setFilterRows([]);
      }
    })();
    return () => { alive = false; };
  }, [sessionId, m.activeSheet, view?.autoFilter, view?.autoFilterRef, m.overrideCells]);

  /* Repaint overlay geometry periodically so masks follow scrolling/zoom. */
  useEffect(() => {
    if (!viewer) return;
    const id = window.setInterval(() => setTick((t) => (t + 1) % 1_000_000), 180);
    return () => window.clearInterval(id);
  }, [viewer]);

  /* Status-bar stats follow the real value of the currently selected cell. */
  const activeAddr = useMemo(() => {
    if (m.editing) return m.activeCell;
    const sel = viewer?.selectionState;
    const ac = sel?.activeCell;
    if (ac) return `${colName(ac.col)}${ac.row}`;
    return m.activeCell;
  }, [m.editing, m.activeCell, viewer, tick]);
  useEffect(() => {
    let alive = true;
    if (!isTauri || !sessionId) { setStatCell(m.cell); return; }
    void ipcM2.xlsxCellGet(sessionId, m.activeSheet, activeAddr).then((c) => { if (alive) setStatCell(c); }).catch(() => { if (alive) setStatCell(null); });
    return () => { alive = false; };
  }, [sessionId, m.activeSheet, activeAddr, m.cell, m.overrideCells]);

  const hiddenRows = useMemo(() => hiddenRowNumbers(filterRows, filter, range), [filter, filterRows, range]);

  const stats = useMemo(() => statsForCell(statCell), [statCell]);

  if (!layout.rightOpen && !view) return null;
  if (!m.editing && !view) return null;

  const geom = (addr: string) => viewer?.getCellViewportRect?.(addr) ?? null;
  const frozen = view ? frozenDividers(view) : { rows: 0, cols: 0 };
  const canvas = viewer?.canvasElement;
  const cr = canvas?.getBoundingClientRect();
  const cols = range ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i) : [];
  const allRows = filterRows;
  const sortedOpenValues = openCol !== null ? filterValueList(allRows, openCol) : [];
  const filterOnOpen = filter && filter.column === openCol ? filter : null;
  const searchText = filterOnOpen?.contains ?? "";
  const listedValues = searchText.trim()
    ? sortedOpenValues.filter((v) => v.toLowerCase().includes(searchText.trim().toLowerCase()))
    : sortedOpenValues;
  const selectedForCol = filterOnOpen?.selected ?? null;

  const openFilter = (e: ReactMouseEvent<HTMLButtonElement>, c: number) => {
    if (openCol === c) { setOpenCol(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setPopoverPos({
      left: Math.max(8, Math.min(r.left - 12, window.innerWidth - 270)),
      top: Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 360)),
    });
    setOpenCol(c);
    if (!filter || filter.column !== c) {
      setFilter({ column: c, selected: null, contains: "" });
    }
  };
  const toggleValue = (v: string, checked: boolean) => {
    if (openCol === null) return;
    const base = filter?.column === openCol ? (filter.selected ?? sortedOpenValues) : sortedOpenValues;
    const next = checked ? [...new Set([...base, v])] : base.filter((x) => x !== v);
    setFilter({
      column: openCol,
      selected: next.length === sortedOpenValues.length ? null : next,
      contains: filter?.column === openCol ? filter.contains : "",
    });
  };

  return (
    <div className="xlsx-view-overlay" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 3, overflow: "hidden" }}>
      {view && cr && frozen.rows > 0 ? (() => { const r = geom(`A${frozen.rows}`); return r ? <div className="xlsx-freeze-line-h" style={{ position: "absolute", left: r.x, top: r.y + r.height, width: cr.width, height: 1, background: "var(--border-strong, #9aa3b2)", zIndex: 2 }} /> : null; })() : null}
      {view && cr && frozen.cols > 0 ? (() => { const r = geom(`${colName(frozen.cols)}1`); return r ? <div className="xlsx-freeze-line-v" style={{ position: "absolute", left: r.x + r.width, top: r.y, width: 1, height: cr.height, background: "var(--border-strong, #9aa3b2)", zIndex: 2 }} /> : null; })() : null}
      {hiddenRows.map((row) => {
        const r = geom(`A${row}`);
        if (!r) return null;
        return (
          <div
            key={`hidden-${row}`}
            className="xlsx-filter-mask"
            aria-hidden="true"
            style={{
              position: "absolute", left: 0, top: r.y, width: (cr?.width ?? 800) + r.x, height: r.height,
              background: "var(--surface-paper, #ffffff)", pointerEvents: "auto", zIndex: 1,
            }}
            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
            onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
          />
        );
      })}
      {view?.autoFilter && range ? cols.map((c) => {
        const r = geom(`${colName(c)}${range.r1}`);
        if (!r) return null;
        const active = filter?.column === c;
        return (
          <div key={c} style={{ position: "absolute", left: r.x + r.width - 22, top: r.y + 2, pointerEvents: "auto", zIndex: 5 }}>
            <button
              type="button"
              className={`xlsx-filter-btn${active ? " is-active" : ""}`}
              aria-label={`筛选 ${colName(c)}`}
              aria-expanded={openCol === c}
              onClick={(e) => openFilter(e, c)}
            >
              {active ? "▾*" : "▾"}
            </button>
          </div>
        );
      }) : null}
      {openCol !== null && range ? createPortal(
        <div
          className="xlsx-filter-popover"
          role="dialog"
          aria-label={`筛选 ${colName(openCol)}`}
          style={{
            position: "fixed", left: popoverPos.left, top: popoverPos.top, zIndex: 400,
            background: "var(--surface-raised, #fff)", color: "var(--text-primary, #111827)",
            border: "1px solid var(--border, #d5d9e2)", borderRadius: 10, padding: 10,
            width: 248, boxShadow: "0 12px 32px rgba(15, 23, 42, 0.22)", pointerEvents: "auto",
            display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div style={{ fontWeight: 600 }}>{colName(openCol)} 列筛选</div>
          <input
            className="xlsx-filter-contains"
            placeholder="文本包含…"
            value={searchText}
            autoFocus
            style={{ width: "100%", boxSizing: "border-box", padding: "5px 8px", borderRadius: 7, border: "1px solid var(--border, #d5d9e2)", background: "var(--surface-sunken, #fff)", color: "inherit" }}
            onChange={(e) => {
              const text = e.target.value;
              setFilter({ column: openCol, selected: selectedForCol, contains: text });
            }}
          />
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" style={{ fontSize: 11.5 }} onClick={() => setFilter({ column: openCol, selected: null, contains: searchText })}>全选</button>
            <button type="button" style={{ fontSize: 11.5 }} onClick={() => setFilter({ column: openCol, selected: [], contains: searchText })}>全不选</button>
            <span style={{ marginLeft: "auto", color: "var(--text-secondary, #6b7280)", fontSize: 11.5 }}>显示 {hiddenRows.length === 0 ? allRows.length : allRows.length - hiddenRows.length}/{allRows.length}</span>
          </div>
          <div className="xlsx-filter-values" style={{ maxHeight: 190, overflow: "auto", display: "flex", flexDirection: "column", gap: 3, padding: "2px 0" }}>
            {listedValues.length === 0 ? <span style={{ color: "var(--text-secondary, #6b7280)" }}>无匹配值</span> : listedValues.map((v) => (
              <label key={v || "__blank"} style={{ display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                <input
                  type="checkbox"
                  checked={selectedForCol === null || selectedForCol.includes(v)}
                  onChange={(e) => toggleValue(v, e.target.checked)}
                />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{v || "（空白）"}</span>
              </label>
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <button type="button" style={{ fontSize: 12 }} onClick={() => { setFilter(null); setOpenCol(null); }}>清除筛选</button>
            <button type="button" style={{ fontSize: 12 }} onClick={() => setOpenCol(null)}>完成</button>
          </div>
        </div>,
        document.body,
      ) : null}
      <div className="xlsx-status-stats" role="status" style={{ position: "absolute", left: 12, bottom: 10, pointerEvents: "auto", fontSize: 12, padding: "4px 10px", borderRadius: 8, background: "var(--glass-bg, rgba(255,255,255,.8))", zIndex: 5 }}>{formatStats(stats)}</div>
    </div>
  );
}
