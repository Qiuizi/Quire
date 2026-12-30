import { describe, expect, it } from "vitest";
import type { DocxBlock } from "../../services/contractM3";
import { docxBlockEditable, docxTextSegments } from "./docxBlockModel";
import { groupDocxTableCells } from "./docxTableGroups";

const block = (over: Partial<DocxBlock>): DocxBlock => ({
  paragraphIndex: 0, kind: "paragraph", headingLevel: null, styleId: null, text: "", textHash: "h",
  table: null, editable: true, readOnlyReasons: [], runs: [], hyperlinks: [], ...over,
});

describe("DOCX edit block model (v0.4.0 third round)", () => {
  it("allows editing paragraphs whose only read-only reason is hyperlink", () => {
    const linkOnly = block({ editable: false, readOnlyReasons: ["hyperlink"], text: "See Link now", hyperlinks: [{ charStart: 4, charEnd: 8, target: { kind: "external", url: "https://example.com" } }] });
    expect(docxBlockEditable(linkOnly)).toBe(true);
    expect(docxBlockEditable(block({ editable: false, readOnlyReasons: ["hyperlink", "bookmark"] }))).toBe(false);
    expect(docxBlockEditable(block({ kind: "tableCell", editable: false, readOnlyReasons: ["table"] }))).toBe(false);
    const segs = docxTextSegments(linkOnly);
    expect(segs.map((s) => s.text)).toEqual(["See ", "Link", " now"]);
    expect(segs[1].link?.target).toEqual({ kind: "external", url: "https://example.com" });
  });

  it("groups table cells into a real row/column grid instead of stacked single-column blocks", () => {
    const cells = [
      block({ paragraphIndex: 5, kind: "tableCell", editable: false, readOnlyReasons: ["table"], text: "A1", table: { tableIndex: 0, row: 0, col: 0 } }),
      block({ paragraphIndex: 6, kind: "tableCell", editable: false, readOnlyReasons: ["table"], text: "B1", table: { tableIndex: 0, row: 0, col: 1 } }),
      block({ paragraphIndex: 7, kind: "tableCell", editable: false, readOnlyReasons: ["table"], text: "A2", table: { tableIndex: 0, row: 1, col: 0 } }),
      block({ paragraphIndex: 8, kind: "paragraph", text: "after" }),
      block({ paragraphIndex: 9, kind: "tableCell", editable: false, readOnlyReasons: ["table"], text: "X", table: { tableIndex: 1, row: 0, col: 0 } }),
    ];
    const grouped = groupDocxTableCells(cells);
    expect(grouped.map((g) => g.kind)).toEqual(["table", "block", "table"]);
    const first = grouped[0];
    if (first.kind !== "table") throw new Error("expected table");
    expect(first.table.colCount).toBe(2);
    expect(first.table.rows.map((r) => r.cells.map((c) => c?.text ?? null))).toEqual([["A1", "B1"], ["A2", null]]);
    const second = grouped[2];
    if (second.kind !== "table") throw new Error("expected table");
    expect(second.table.rows[0]?.cells[0]?.text).toBe("X");
  });
});
