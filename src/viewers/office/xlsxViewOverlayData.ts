import type { XlsxCellM2 } from "../../services/contractM2";
import { filterColumnValues, selectionStats, visibleRows, type SelectionStats, type XlsxFilterState } from "../../services/contractV040";

export interface FilterRow { row: number; values: Record<number, string> }

/** Sorted unique display values for a column (includes empty string for blank cells). */
export function filterValueList(rows: FilterRow[], column: number): string[] {
  return [...filterColumnValues(rows.map((r) => r.values), column)].sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
}

/** Data row numbers (1-based sheet rows) hidden by the active filter. */
export function hiddenRowNumbers(rows: FilterRow[], filter: XlsxFilterState | null, range: { r1: number; c1: number; r2: number; c2: number } | null): number[] {
  if (!filter || !range || filter.column < range.c1 || filter.column > range.c2 || rows.length === 0) return [];
  const vis = visibleRows(rows.map((r) => r.values), filter);
  return rows.filter((_, i) => vis[i] === false).map((r) => r.row);
}

/** Selection-bar stats from the real value of the selected cell (blank counts as 0 selected cells). */
export function statsForCell(cell: XlsxCellM2 | null | undefined): SelectionStats {
  if (!cell || cell.valueType === "empty") return selectionStats([]);
  return selectionStats([{ valueType: cell.valueType, value: cell.value, display: cell.display, visible: true }]);
}

/** Build filter rows from one window chunk (cells are 0-based window rows, keys use 1-based column numbers). */
export function filterRowsFromChunk(cells: XlsxCellM2[][], firstRowNumber: number, colStart1: number): FilterRow[] {
  return cells.map((rowCells, i) => {
    const values: Record<number, string> = {};
    (rowCells ?? []).forEach((cell, k) => { values[colStart1 + k] = cell?.display ?? ""; });
    return { row: firstRowNumber + i, values };
  });
}

export interface SelectionAreaLike {
  kind: string;
  top?: number;
  left?: number;
  bottom?: number;
  right?: number;
  firstRow?: number;
  lastRow?: number;
  firstColumn?: number;
  lastColumn?: number;
}

export interface SelectionStateLike {
  activeCell?: { row: number; col: number } | null;
  areas?: readonly SelectionAreaLike[];
  activeAreaIndex?: number;
}

export interface SheetDimensions {
  rowCount: number;
  columnCount: number;
}

export interface ReadSelectionRect {
  row0: number;
  col0: number;
  rowCount: number;
  colCount: number;
  cellCount: number;
}

/**
 * Convert the viewer's native selection (single cell / drag / Shift-extend / row / column / whole sheet)
 * into 0-based read-window rectangles, capped at maxCells.
 */
export function readSelectionRects(
  selection: SelectionStateLike | null | undefined,
  dims: SheetDimensions | null | undefined,
  maxCells = 20_000,
): ReadSelectionRect[] {
  const maxRows = Math.max(1, Math.floor(dims?.rowCount ?? 0) || 1_048_576);
  const maxCols = Math.max(1, Math.floor(dims?.columnCount ?? 0) || 16_384);
  const areas: SelectionAreaLike[] = selection?.areas?.length
    ? [...selection.areas]
    : selection?.activeCell
      ? [{ kind: "cells", top: selection.activeCell.row, left: selection.activeCell.col, bottom: selection.activeCell.row, right: selection.activeCell.col }]
      : [];
  const out: ReadSelectionRect[] = [];
  let budget = Math.max(1, Math.floor(maxCells));
  for (const area of areas) {
    if (budget <= 0) break;
    let r1 = 1, c1 = 1, r2 = maxRows, c2 = maxCols;
    if (area.kind === "cells") {
      r1 = Math.min(area.top ?? 1, area.bottom ?? 1);
      r2 = Math.max(area.top ?? 1, area.bottom ?? 1);
      c1 = Math.min(area.left ?? 1, area.right ?? 1);
      c2 = Math.max(area.left ?? 1, area.right ?? 1);
    } else if (area.kind === "rows") {
      r1 = Math.min(area.firstRow ?? 1, area.lastRow ?? 1);
      r2 = Math.max(area.firstRow ?? 1, area.lastRow ?? 1);
      c1 = 1; c2 = dims?.columnCount && dims.columnCount > 0 ? Math.floor(dims.columnCount) : Math.min(maxCols, 50);
    } else if (area.kind === "columns") {
      c1 = Math.min(area.firstColumn ?? 1, area.lastColumn ?? 1);
      c2 = Math.max(area.firstColumn ?? 1, area.lastColumn ?? 1);
      r1 = 1; r2 = dims?.rowCount && dims.rowCount > 0 ? Math.floor(dims.rowCount) : Math.min(maxRows, 200);
    } else if (area.kind === "sheet") {
      r1 = 1; c1 = 1; r2 = maxRows; c2 = maxCols;
    } else {
      continue;
    }
    r1 = Math.max(1, Math.min(maxRows, r1));
    r2 = Math.max(1, Math.min(maxRows, r2));
    c1 = Math.max(1, Math.min(maxCols, c1));
    c2 = Math.max(1, Math.min(maxCols, c2));
    if (r2 < r1 || c2 < c1) continue;
    const colCount = c2 - c1 + 1;
    let rowCount = r2 - r1 + 1;
    let cellCount = rowCount * colCount;
    if (cellCount > budget) {
      rowCount = Math.floor(budget / colCount);
      if (rowCount <= 0) continue;
      cellCount = rowCount * colCount;
    }
    out.push({ row0: r1 - 1, col0: c1 - 1, rowCount, colCount, cellCount });
    budget -= cellCount;
  }
  return out;
}

export function selectionKey(selection: SelectionStateLike | null | undefined): string {
  if (!selection) return "";
  const areas = selection.areas ?? [];
  if (areas.length) {
    return areas.map((a) => a.kind === "cells"
      ? `c:${a.top}:${a.left}:${a.bottom}:${a.right}`
      : a.kind === "rows" ? `r:${a.firstRow}:${a.lastRow}`
      : a.kind === "columns" ? `k:${a.firstColumn}:${a.lastColumn}` : "s").join("|") + `#${selection.activeAreaIndex ?? 0}`;
  }
  const ac = selection.activeCell;
  return ac ? `c:${ac.row}:${ac.col}:${ac.row}:${ac.col}#0` : "";
}

export function statsForCells(cells: Array<XlsxCellM2 | null | undefined>): SelectionStats {
  const values = [];
  for (const cell of cells) {
    if (!cell || cell.valueType === "empty") continue;
    values.push({ valueType: cell.valueType, value: cell.value, display: cell.display, visible: true });
  }
  return selectionStats(values);
}

/** Sheet currently shown by the canvas viewer: edit mode follows the model, reading mode follows the live canvas. */
export function overlaySheetIndex(viewer: unknown, fallback: number): number {
  if (!viewer || typeof viewer !== "object") return fallback;
  const idx = (viewer as { sheetIndex?: unknown }).sheetIndex;
  return typeof idx === "number" && Number.isFinite(idx) && idx >= 0 ? idx : fallback;
}

export interface ModelOverlayEntry {
  key: string;
  address: string;
  cell: XlsxCellM2;
  dirty: boolean;
}

/**
 * Cells from the current in-memory edit model that must override the saved canvas projection.
 * Used in both edit and reading modes so unsaved values / recalc overrides stay visible.
 */
export function modelOverlayEntries(
  overrideCells: Record<string, XlsxCellM2>,
  changedCells: Record<string, XlsxCellM2>,
  sheetIndex: number,
  skipAddress?: string | null,
): ModelOverlayEntry[] {
  const shown: Record<string, XlsxCellM2> = { ...overrideCells, ...changedCells };
  const skip = skipAddress ? skipAddress.toUpperCase() : null;
  const out: ModelOverlayEntry[] = [];
  for (const [key, cell] of Object.entries(shown)) {
    const i = key.indexOf(":");
    if (i < 0 || Number(key.slice(0, i)) !== sheetIndex) continue;
    const address = key.slice(i + 1);
    if (skip && address.toUpperCase() === skip) continue;
    out.push({ key, address, cell, dirty: Boolean(changedCells[key]) });
  }
  return out;
}

export interface CellViewportRect { x: number; y: number; width: number; height: number }
export interface ClientBox { left: number; top: number }

/** Convert viewer.canvas-relative cell rect to overlay-root coordinates (accounts for canvas top/left offset). */
export function overlayCellRect(rect: CellViewportRect | null | undefined, canvasBox: ClientBox, rootBox: ClientBox): CellViewportRect | null {
  if (!rect) return null;
  return {
    x: rect.x + (canvasBox.left - rootBox.left),
    y: rect.y + (canvasBox.top - rootBox.top),
    width: rect.width,
    height: rect.height,
  };
}
