import { describe, expect, it } from "vitest";
import { paneNameFrom, savedToastFor } from "./savePaneToast";
import { resolveFocusedTabId } from "../stores/splitStore";

describe("C focus routing and pane save toast", () => {
  it("resolves focused tab for single/split left/split right", () => {
    const tabs = ["a", "b"];
    expect(resolveFocusedTabId("a", null, false, "secondary", tabs)).toBe("a");
    expect(resolveFocusedTabId("a", "b", true, "primary", tabs)).toBe("a");
    expect(resolveFocusedTabId("a", "b", true, "secondary", tabs)).toBe("b");
    expect(resolveFocusedTabId("a", "gone", true, "secondary", tabs)).toBe("a");
  });
  it("formats save toast with pane name", () => {
    expect(paneNameFrom("a", "a", "b")).toBe("左栏");
    expect(paneNameFrom("b", "a", "b")).toBe("右栏");
    expect(paneNameFrom("a", "a", null)).toBe("");
    expect(savedToastFor("b", "a", "b", "读书笔记.md")).toBe("已保存右栏：读书笔记.md");
    expect(savedToastFor("a", "a", "b", "a.md")).toBe("已保存左栏：a.md");
    expect(savedToastFor("a", "a", null, "a.md")).toBe("已保存：a.md");
  });
});
