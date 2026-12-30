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
