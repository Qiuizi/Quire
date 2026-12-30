import { describe, expect, it } from "vitest";
import { codeViewerBarVisible } from "../../viewers/code/codeViewerChrome";
import { isPrintPreviewDisabled } from "./ToolbarBits";

describe("v0.4.0 misc UI fixes", () => {
  it("hides the floating 阅读 Aa bar while editing code", () => {
    expect(codeViewerBarVisible(true)).toBe(false);
    expect(codeViewerBarVisible(false)).toBe(true);
  });
  it("greys out print preview for PPTX only", () => {
    expect(isPrintPreviewDisabled("pptx")).toBe(true);
    expect(isPrintPreviewDisabled("docx")).toBe(false);
    expect(isPrintPreviewDisabled("xlsx")).toBe(false);
    expect(isPrintPreviewDisabled("pdf")).toBe(false);
  });
});
