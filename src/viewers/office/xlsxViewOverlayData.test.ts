import { describe, expect, it } from "vitest";
import type { XlsxCellM2 } from "../../services/contractM2";
import { filterRowsFromChunk, filterValueList, hiddenRowNumbers, readSelectionRects, selectionKey, statsForCell, statsForCells } from "./xlsxViewOverlayData";
import { syncHiddenRowsInEngine, syncViewerHiddenRows } from "./xlsxRowVisibility";

const cell = (display: string, value: string | number = display): XlsxCellM2 => ({
  address: "A1", valueType: typeof value === "number" ? "number" : "string", value, display, formula: null, style: null,
});

describe("XLSX filter overlay model", () => {
  const rows = filterRowsFromChunk([
    [cell("苹果", 10), cell("1")],
    [cell("香蕉", 20), cell("2")],
    [cell("苹果", 30), cell("3")],
  ], 2, 2);

  it("lists sorted unique column values and hides rows not selected", () => {
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4]);
    expect(filterValueList(rows, 2)).toEqual(["苹果", "香蕉"].sort((a, b) => a.localeCompare(b, "zh-CN")));
    const hidden = hiddenRowNumbers(rows, { column: 2, selected: ["苹果"], contains: "" }, { r1: 1, c1: 2, r2: 4, c2: 3 });
    expect(hidden).toEqual([3]);
    expect(hiddenRowNumbers(rows, null, { r1: 1, c1: 2, r2: 4, c2: 3 })).toEqual([]);
    expect(hiddenRowNumbers(rows, { column: 9, selected: [], contains: "" }, { r1: 1, c1: 2, r2: 4, c2: 3 })).toEqual([]);
  });

  it("computes selection stats from the real cell value (not just edited cells)", () => {
    expect(statsForCell(cell("12", 12)).sum).toBe(12);
    expect(statsForCell(cell("12", 12)).average).toBe(12);
    expect(statsForCell({ ...cell(""), valueType: "empty", value: null }).count).toBe(0);
    expect(statsForCell(null).count).toBe(0);
  });

  it("converts native read-mode selections (drag/Shift/row/column/sheet) into read rectangles and range stats", () => {
    const dims = { rowCount: 20, columnCount: 6 };
    const single = readSelectionRects({ activeCell: { row: 4, col: 2 }, areas: [{ kind: "cells", top: 4, left: 2, bottom: 4, right: 2 }], activeAreaIndex: 0 }, dims);
    expect(single).toEqual([{ row0: 3, col0: 1, rowCount: 1, colCount: 1, cellCount: 1 }]);
    expect(selectionKey({ areas: [{ kind: "cells", top: 4, left: 2, bottom: 4, right: 2 }], activeAreaIndex: 0 })).toBe("c:4:2:4:2#0");
    const range = readSelectionRects({ activeCell: { row: 2, col: 2 }, areas: [{ kind: "cells", top: 2, left: 2, bottom: 4, right: 3 }], activeAreaIndex: 0 }, dims);
    expect(range).toEqual([{ row0: 1, col0: 1, rowCount: 3, colCount: 2, cellCount: 6 }]);
    const rows = readSelectionRects({ activeCell: { row: 2, col: 1 }, areas: [{ kind: "rows", firstRow: 2, lastRow: 3 }], activeAreaIndex: 0 }, dims);
    expect(rows[0]).toMatchObject({ row0: 1, col0: 0, rowCount: 2, colCount: 6 });
    const cols = readSelectionRects({ activeCell: { row: 1, col: 2 }, areas: [{ kind: "columns", firstColumn: 2, lastColumn: 3 }], activeAreaIndex: 0 }, dims);
    expect(cols[0]).toMatchObject({ row0: 0, col0: 1, rowCount: 20, colCount: 2 });
    const capped = readSelectionRects({ activeCell: { row: 1, col: 1 }, areas: [{ kind: "sheet" }], activeAreaIndex: 0 }, dims, 10);
    expect(capped[0]).toMatchObject({ row0: 0, col0: 0, colCount: 6, rowCount: 1, cellCount: 6 });
    const s = statsForCells([
      { ...cell("12", 12), address: "A1" },
      { ...cell("8", 8), address: "A2" },
      { ...cell(""), valueType: "empty", value: null, address: "A3" },
    ]);
    expect(s).toEqual({ count: 2, numericCount: 2, sum: 20, average: 10 });
  });

  it("actually hides filtered rows by zeroing worksheet rowHeights and restores them", () => {
    const ws = { rowHeights: { 1: 22, 2: 22, 3: 22, 4: 22 } as Record<number, number> };
    let mutations = 0;
    const engine = { currentWorksheet: ws, afterOutlineMutation: (target: unknown) => { if (target === ws) mutations += 1; } };
    expect(syncHiddenRowsInEngine(engine, [3])).toBe(true);
    expect(ws.rowHeights[3]).toBe(0);
    expect(ws.rowHeights[2]).toBe(22);
    expect(mutations).toBe(1);
    expect(syncHiddenRowsInEngine(engine, [3])).toBe(false);
    expect(syncHiddenRowsInEngine(engine, [])).toBe(true);
    expect(ws.rowHeights[3]).toBe(22);
    expect(mutations).toBe(2);
    expect(syncHiddenRowsInEngine({}, [1])).toBe(false);
    // The real XlsxViewer instance exposes currentWorksheet directly (no .engine wrapper).
    let directMutations = 0;
    const viewer = { currentWorksheet: ws, afterOutlineMutation: (target: unknown) => { if (target === ws) directMutations += 1; } };
    expect(syncViewerHiddenRows(viewer, [2])).toBe(true);
    expect(ws.rowHeights[2]).toBe(0);
    expect(ws.rowHeights[3]).toBe(22);
    expect(directMutations).toBe(1);
    expect(syncViewerHiddenRows(viewer, [])).toBe(true);
    expect(ws.rowHeights[2]).toBe(22);
    expect(syncViewerHiddenRows(null, [2])).toBe(false);
  });
});
