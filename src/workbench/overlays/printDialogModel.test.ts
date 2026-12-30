import { describe, expect, it } from "vitest";
import { defaultPrintTargetPath, exportProgressPercent, normalizePdfTarget } from "./printDialogModel";

describe("P13 print preview dialog model", () => {
  it("derives an explicit save-to path beside the source document", () => {
    expect(defaultPrintTargetPath("D:\\Docs\\报告.docx")).toBe("D:\\Docs\\报告-导出.pdf");
    expect(defaultPrintTargetPath("/tmp/notes.xlsx")).toBe("/tmp/notes-导出.pdf");
    expect(defaultPrintTargetPath("C:\\a\\plain")).toBe("C:\\a\\plain-导出.pdf");
    expect(normalizePdfTarget(" D:\\out\\x ")).toBe("D:\\out\\x.pdf");
    expect(normalizePdfTarget("D:\\out\\x.PDF")).toBe("D:\\out\\x.PDF");
    expect(normalizePdfTarget("   ")).toBe("");
  });

  it("maps backend progress phases to a monotonic percentage", () => {
    expect(exportProgressPercent("prepare", 1, 1)).toBe(10);
    expect(exportProgressPercent("render", 0, 1)).toBe(10);
    expect(exportProgressPercent("render", 1, 1)).toBe(60);
    expect(exportProgressPercent("slice", 1, 2)).toBe(68);
    expect(exportProgressPercent("pdf", 1, 1)).toBe(95);
    expect(exportProgressPercent("verify", 1, 1)).toBe(100);
    expect(exportProgressPercent("unknown", 1, 1)).toBe(0);
  });
});
