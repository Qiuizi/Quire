import { describe, expect, it } from "vitest";
import { codeViewerBarVisible } from "../../viewers/code/codeViewerChrome";
import { isPrintPreviewDisabled } from "./ToolbarBits";

describe("v0.4.0 misc UI fixes", () => {
  it("removes the floating 阅读 Aa bar in code reading and editing modes", () => {
    expect(codeViewerBarVisible(true)).toBe(false);
    expect(codeViewerBarVisible(false)).toBe(false);
  });
  it("greys out print preview for PPTX only", () => {
    expect(isPrintPreviewDisabled("pptx")).toBe(true);
    expect(isPrintPreviewDisabled("docx")).toBe(false);
    expect(isPrintPreviewDisabled("xlsx")).toBe(false);
    expect(isPrintPreviewDisabled("pdf")).toBe(false);
  });
});
