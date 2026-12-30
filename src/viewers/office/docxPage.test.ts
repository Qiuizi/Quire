import { describe, expect, it } from "vitest";
import { MARGIN_PRESETS, identifyDocxPaper, pageMarginPatch, sectionForParagraph, validateMargins } from "./docxPageActions";

describe("J DOCX page margins", () => {
  it("provides preset values in cm and validates range sums", () => {
    expect(MARGIN_PRESETS.normal).toEqual({ top: 2.54, bottom: 2.54, left: 2.54, right: 2.54 });
    expect(MARGIN_PRESETS.narrow.left).toBe(1.27);
    expect(MARGIN_PRESETS.wide.left).toBe(5.08);
    expect(validateMargins(MARGIN_PRESETS.normal, 21, 29.7).ok).toBe(true);
    expect(validateMargins({ top: 2, bottom: 2, left: 10, right: 11 }, 21, 29.7).ok).toBe(false);
    expect(validateMargins({ top: 56, bottom: 1, left: 2, right: 2 }, 21, 29.7).ok).toBe(false);
  });
  it("builds section/document patches and maps paragraph to section", () => {
    expect(pageMarginPatch("section", 1, MARGIN_PRESETS.narrow)).toEqual({ type: "setSectionPageMargins", applyTo: "section", sectionIndex: 1, marginTopCm: 1.27, marginBottomCm: 1.27, marginLeftCm: 1.27, marginRightCm: 1.27 });
    expect(pageMarginPatch("document", 0, MARGIN_PRESETS.wide)).not.toHaveProperty("sectionIndex");
    expect(sectionForParagraph(0, 10, 2)).toBe(0);
    expect(sectionForParagraph(7, 10, 2)).toBe(1);
    expect(sectionForParagraph(2, 10, 1)).toBe(0);
  });
  it("identifies actual DOCX page size (pgSz) instead of hardcoding A4", () => {
    expect(identifyDocxPaper(21.59, 27.94)).toBe("Letter");
    expect(identifyDocxPaper(27.94, 21.59)).toBe("Letter");
    expect(identifyDocxPaper(21.0, 29.7)).toBe("A4");
    expect(identifyDocxPaper(29.7, 42.0)).toBe("A3");
    expect(identifyDocxPaper(14.8, 21.0)).toBe("A5");
    expect(identifyDocxPaper(17.6, 25.0)).toBe("B5");
    expect(identifyDocxPaper(21.59, 35.56)).toBe("Legal");
    expect(identifyDocxPaper(20.0, 26.0)).toBe("自定义");
  });
});
