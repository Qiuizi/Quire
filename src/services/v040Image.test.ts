import { describe, expect, it } from "vitest";
import { IMAGE_TOOLBAR_MAX_CONTROLS, clampZoom, fitZoom, formatLabel, formatZoom, imageErrorText, nextRotation } from "./contractV040";
import { imageToolbarKey } from "../workbench/toolbars/imageToolbarState";

describe("O image viewer helpers", () => {
  it("maps image errors to required Chinese messages", () => {
    expect(imageErrorText("IMAGE_TOO_LARGE")).toBe("图片尺寸过大，无法打开");
    expect(imageErrorText("FILE_TOO_LARGE")).toBe("图片文件过大，无法打开");
    expect(imageErrorText("PARSE_FAILED")).toBe("图片已损坏或无法读取");
    expect(imageErrorText("UNSUPPORTED_FORMAT")).toBe("暂不支持这种图片格式");
  });
  it("fits without upscaling beyond 100% and clamps 5%-800%", () => {
    expect(fitZoom(1000, 500, 500, 500)).toBe(0.5);
    expect(fitZoom(100, 100, 500, 500)).toBe(1);
    expect(clampZoom(0.01)).toBe(0.05);
    expect(clampZoom(20)).toBe(8);
    expect(formatZoom(0.125)).toBe("13%");
    expect(formatLabel("jpeg")).toBe("JPG");
    expect(IMAGE_TOOLBAR_MAX_CONTROLS).toBeLessThanOrEqual(16);
  });
  it("cycles view rotation without writing and normalizes toolbar key", () => {
    expect(nextRotation(0, -1)).toBe(3);
    expect(nextRotation(3, 1)).toBe(0);
    expect(imageToolbarKey("C:/Docs/A.PNG")).toBe("c:\\docs\\a.png");
  });
});

