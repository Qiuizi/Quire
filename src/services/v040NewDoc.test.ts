import { describe, expect, it } from "vitest";
import { NEW_DOC_TYPES, defaultFileName, describeNewDocError, filtersForKind, numberedPath } from "./contractV040";

describe("K new document helpers", () => {
  it("lists five document types and allowed templates per contract", () => {
    expect(NEW_DOC_TYPES.map((t) => t.kind)).toEqual(["markdown", "text", "docx", "xlsx", "csv"]);
    expect(NEW_DOC_TYPES.find((t) => t.kind === "markdown")!.templates.map((t) => t.id)).toEqual(["blank", "readingNotes", "meetingNotes"]);
    expect(NEW_DOC_TYPES.find((t) => t.kind === "docx")!.templates).toHaveLength(3);
    expect(NEW_DOC_TYPES.find((t) => t.kind === "xlsx")!.templates.map((t) => t.id)).toEqual(["blank"]);
    expect(defaultFileName("docx")).toBe("未命名文档.docx");
    expect(filtersForKind("csv")).toEqual([{ name: "CSV", extensions: ["csv"] }]);
  });
  it("auto-numbers without overwriting existing extension", () => {
    expect(numberedPath("C:\\docs\\未命名文档.docx", 2)).toBe("C:\\docs\\未命名文档 (2).docx");
    expect(numberedPath("C:\\docs\\未命名文档", 3)).toBe("C:\\docs\\未命名文档 (3)");
    expect(describeNewDocError({ code: "TARGET_EXISTS" }).message).toBe("已有同名文件");
    expect(describeNewDocError({ code: "INVALID_ARGUMENT", details: { reason: "extensionMismatch" } }).message).toBe("扩展名与类型不符");
    expect(describeNewDocError({ code: "INVALID_ARGUMENT", details: { reason: "unknownTemplate" } }).message).toBe("模板不可用");
    expect(describeNewDocError({ code: "DISK_FULL" }).message).toContain("磁盘空间不足");
  });
});

