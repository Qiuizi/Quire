import { describe, expect, it } from "vitest";
import type { XlsxCellM2 } from "../../services/contractM2";
import { filterRowsFromChunk, filterValueList, hiddenRowNumbers, statsForCell } from "./xlsxViewOverlayData";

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
});
