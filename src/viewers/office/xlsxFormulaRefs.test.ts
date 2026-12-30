import { describe, expect, it } from "vitest";
import { FORMULA_REF_COLORS, insertRefAtCaret, insertReferenceInFormulaDraft, moveRefAtCaret, moveReferenceInFormulaDraft, normalizeRange, parseFormulaRefs, rangeLabel, refAtCaret } from "./xlsxFormulaRefs";

describe("XLSX formula reference editing", () => {
  it("parses refs/ranges outside strings and locates the ref at caret", () => {
    const refs = parseFormulaRefs("SUM(D2:D8)+B2");
    expect(refs.map((r) => r.text)).toEqual(["D2:D8", "B2"]);
    expect(refs[0].range).toEqual({ r1: 2, c1: 4, r2: 8, c2: 4 });
    expect(refAtCaret("SUM(D2:D8)+B2", 6)?.text).toBe("D2:D8");
    expect(refAtCaret("SUM(D2:D8)+B2", 1)).toBeNull();
    expect(parseFormulaRefs("SUM(\"A1\")+B2").map((r) => r.text)).toEqual(["B2"]);
  });
  it("inserts, normalizes and moves references", () => {
    expect(rangeLabel({ r1: 2, c1: 4, r2: 8, c2: 4 })).toBe("D2:D8");
    expect(rangeLabel({ r1: 2, c1: 4, r2: 2, c2: 4 })).toBe("D2");
    expect(normalizeRange({ row: 8, col: 4 }, { row: 2, col: 4 })).toEqual({ r1: 2, c1: 4, r2: 8, c2: 4 });
    const ins = insertRefAtCaret("SUM()", 4, { r1: 2, c1: 4, r2: 8, c2: 4 });
    expect(ins.body).toBe("SUM(D2:D8)");
    expect(ins.caret).toBe(9);
    const moved = moveRefAtCaret("SUM(D2:D8)", 8, "ArrowRight");
    expect(moved.moved).toBe(true);
    expect(moved.body).toBe("SUM(E2:E8)");
    expect(moveRefAtCaret("SUM()", 4, "ArrowDown").moved).toBe(false);
    expect(FORMULA_REF_COLORS.length).toBeGreaterThanOrEqual(4);
  });
  it("inserts and moves reference tokens in the full formula draft without off-by-one", () => {
    const inserted = insertReferenceInFormulaDraft("=SUM()", 5, { r1: 2, c1: 4, r2: 8, c2: 4 });
    expect(inserted.draft).toBe("=SUM(D2:D8)");
    expect(inserted.caret).toBe(10);
    const movedRight = moveReferenceInFormulaDraft(inserted.draft, inserted.caret, "ArrowRight");
    expect(movedRight.moved).toBe(true);
    expect(movedRight.draft).toBe("=SUM(E2:E8)");
    expect(movedRight.caret).toBe(10);
    const movedDown = moveReferenceInFormulaDraft(movedRight.draft, movedRight.caret, "ArrowDown");
    expect(movedDown.draft).toBe("=SUM(E3:E9)");
    expect(movedDown.caret).toBe(10);
    const notOnRef = moveReferenceInFormulaDraft("=SUM(1+2)", 8, "ArrowRight");
    expect(notOnRef.moved).toBe(false);
  });
});
