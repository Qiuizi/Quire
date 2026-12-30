import { describe, expect, it } from "vitest";
import { colName, filterColumnValues, formatStats, frozenDividers, parseRangeRef, rowMatchesFilter, selectionStats, visibleRows } from "./contractV040";

describe("L XLSX freeze/filter/status helpers", () => {
  it("parses autoFilter ranges and column names", () => {
    expect(parseRangeRef("$A$1:$D$10")).toEqual({ r1: 1, c1: 1, r2: 10, c2: 4 });
    expect(parseRangeRef("bad")).toBeNull();
    expect(colName(1)).toBe("A");
    expect(colName(27)).toBe("AA");
    expect(frozenDividers({ sheetIndex: 0, frozen: { rows: 2, cols: 1 }, autoFilter: false, autoFilterRef: null })).toEqual({ rows: 2, cols: 1 });
  });
  it("filters by checked values and contains text without mutating data", () => {
    const rows = [{ 1: "apple" }, { 1: "banana" }, { 1: "apricot" }, { 1: "" }];
    expect(filterColumnValues(rows, 1)).toEqual(["apple", "banana", "apricot", ""]);
    expect(visibleRows(rows, { column: 1, selected: null, contains: "ap" })).toEqual([true, false, true, false]);
    expect(visibleRows(rows, { column: 1, selected: ["banana"], contains: "" })).toEqual([false, true, false, false]);
    expect(rowMatchesFilter({ 1: "APPLE" }, { column: 1, selected: null, contains: "ap" })).toBe(true);
  });
  it("computes status stats only from visible cells", () => {
    const s = selectionStats([
      { valueType: "number", value: 2, visible: true },
      { valueType: "number", value: 3, visible: true },
      { valueType: "number", value: 100, visible: false },
      { valueType: "string", value: "x", visible: true },
    ]);
    expect(s).toEqual({ count: 3, numericCount: 2, sum: 5, average: 2.5 });
    expect(formatStats(s)).toBe("计数 3 · 数值 2 · 求和 5 · 平均值 2.5");
    expect(selectionStats([{ valueType: "string", value: "x" }]).average).toBeNull();
  });
});
