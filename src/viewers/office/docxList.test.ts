import { describe, expect, it } from "vitest";
import { DOCX_EDIT_TOOLBAR_CONTROL_COUNT } from "../../workbench/toolbars/DocxEditToolbar";
import { canRestartNumbering, docxListMarkerLabels, listPatchFor, selectedListKind } from "./docxEditActions";
import type { DocxBlock } from "../../services/contractM3";

const block = { paragraphIndex: 2, kind: "paragraph", headingLevel: null, styleId: null, text: "item", textHash: "h", table: null, editable: true, readOnlyReasons: [], runs: [], list: null } as DocxBlock;
const numbered = { ...block, paragraphIndex: 3, list: { numId: "3", level: 1, listKind: "numbered" as const } };

describe("H DOCX list editing", () => {
  it("keeps DOCX edit Row 2 within budget with list split control", () => {
    expect(DOCX_EDIT_TOOLBAR_CONTROL_COUNT).toBe(16);
    expect(DOCX_EDIT_TOOLBAR_CONTROL_COUNT).toBeLessThanOrEqual(18);
  });
  it("builds setList/changeListLevel patches from DocxBlock.list", () => {
    expect(listPatchFor(block, "bullet")).toEqual({ type: "setList", paragraphIndexes: [2], baseTextHashes: ["h"], listKind: "bullet" });
    expect(listPatchFor(block, "numbered")).toMatchObject({ listKind: "numbered", numberingMode: "continue" });
    expect(listPatchFor(block, "none")).toMatchObject({ listKind: "none" });
    expect(listPatchFor(numbered, "restart")).toMatchObject({ type: "setList", numberingMode: "restart" });
    expect(listPatchFor(block, "restart")).toBeNull();
    expect(selectedListKind([block, numbered], 3)).toBe("numbered");
    expect(canRestartNumbering([block, numbered], 3)).toBe(true);
    expect(canRestartNumbering([block], 2)).toBe(false);
  });
  it("renders list markers for editing mode (bullets by level and numbered counters)", () => {
    const bullets = [
      { ...block, paragraphIndex: 1, list: { numId: "1", level: 0, listKind: "bullet" as const } },
      { ...block, paragraphIndex: 2, list: { numId: "1", level: 1, listKind: "bullet" as const } },
      { ...block, paragraphIndex: 3, list: { numId: "1", level: 2, listKind: "bullet" as const } },
    ];
    expect(docxListMarkerLabels(bullets)).toEqual(new Map([[1, "•"], [2, "◦"], [3, "▪"]]));
    const nums = [
      { ...numbered, paragraphIndex: 4 },
      { ...numbered, paragraphIndex: 5 },
      { ...numbered, paragraphIndex: 6, list: { numId: "9", level: 0, listKind: "numbered" as const } },
    ];
    const labels = docxListMarkerLabels(nums);
    expect(labels.get(4)).toBe("1.");
    expect(labels.get(5)).toBe("2.");
    expect(labels.get(6)).toBe("1.");
  });
});




