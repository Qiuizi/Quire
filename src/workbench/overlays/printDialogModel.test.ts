import { describe, expect, it } from "vitest";
import { defaultPrintTargetPath, exportProgressPercent, normalizePdfTarget, printFailureMessage } from "./printDialogModel";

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

  it("surfaces the real backend message when printing fails", () => {
    expect(printFailureMessage({ code: "NOT_FOUND", message: "预览尚未生成" })).toBe("预览尚未生成，请稍候再打印");
    expect(printFailureMessage({ code: "IO_ERROR", message: "ShowPrintUI 调用失败：拒绝访问" })).toBe("无法调用系统打印：ShowPrintUI 调用失败：拒绝访问");
    expect(printFailureMessage({})).toBe("无法调用系统打印");
  });
});
