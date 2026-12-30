import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  focused: "right" as string | null,
  tabs: [] as { id: string; adapter: unknown }[],
  docxSaveAsFlow: vi.fn(async (..._a: unknown[]) => true),
  docxOverwriteFlow: vi.fn(async (..._a: unknown[]) => true),
  saveXlsxAs: vi.fn(async (..._a: unknown[]) => true),
  saveTab: vi.fn(async (..._a: unknown[]) => true),
  saveTabAsCopy: vi.fn(async (..._a: unknown[]) => true),
}));

vi.mock("../../stores/splitStore", () => ({
  getFocusedTabId: () => h.focused,
  getSplit: () => ({ splitTabId: h.tabs[1]?.id ?? null }),
}));
vi.mock("../../stores/workspaceStore", () => ({
  getWorkspace: () => ({ activeTabId: h.tabs[0]?.id ?? null, tabs: h.tabs }),
}));
vi.mock("../../stores/docxEditStore", () => ({
  getDocxEdit: () => ({ active: true, activeTabId: "right" }),
}));
vi.mock("../../viewers/office/docxEditActions", () => ({
  docxSaveAsFlow: (...a: unknown[]) => h.docxSaveAsFlow(...a),
  docxOverwriteFlow: (...a: unknown[]) => h.docxOverwriteFlow(...a),
}));
vi.mock("../../viewers/office/xlsxEditModel", () => ({ saveXlsxAs: (...a: unknown[]) => h.saveXlsxAs(...a) }));
vi.mock("../../stores/editStore", () => ({
  saveTab: (...a: unknown[]) => h.saveTab(...a),
  saveTabAsCopy: (...a: unknown[]) => h.saveTabAsCopy(...a),
}));
vi.mock("../../workbench/toolbars/codeToolbarState", () => ({ codeToolbarKey: (p: string) => `key:${p}` }));

import { saveFocused } from "./saveRouter";

function adapter(kind: string, path = "C:/x/file") {
  return { kind, handle: { tabId: "right", path, docId: 1, rev: 1 }, capabilities: { edit: true, cellEdit: kind === "xlsx" } };
}

describe("C saveFocused routes to focused split pane", () => {
  beforeEach(() => { vi.clearAllMocks(); h.focused = "right"; });

  it("routes docx save/saveAs", async () => {
    h.tabs = [{ id: "left", adapter: adapter("markdown") }, { id: "right", adapter: adapter("docx") }];
    await saveFocused("save");
    expect(h.docxSaveAsFlow).toHaveBeenCalledTimes(1);
    await saveFocused("saveAs");
    expect(h.docxOverwriteFlow).toHaveBeenCalledTimes(1);
    expect(h.saveTab).not.toHaveBeenCalled();
  });

  it("routes xlsx to saveXlsxAs with focused tab id", async () => {
    h.tabs = [{ id: "left", adapter: adapter("markdown") }, { id: "right", adapter: adapter("xlsx") }];
    await saveFocused("save");
    expect(h.saveXlsxAs).toHaveBeenCalledWith("right", expect.objectContaining({ kind: "xlsx" }));
    expect(h.saveTab).not.toHaveBeenCalled();
  });

  it("routes markdown/text to editStore for focused tab", async () => {
    h.tabs = [{ id: "left", adapter: adapter("markdown") }, { id: "right", adapter: adapter("markdown") }];
    await saveFocused("save");
    expect(h.saveTab).toHaveBeenCalledWith("right", "normal");
    await saveFocused("saveAs");
    expect(h.saveTabAsCopy).toHaveBeenCalledWith("right");
  });

  it("dispatches code command with focused path key", async () => {
    h.tabs = [{ id: "left", adapter: adapter("markdown") }, { id: "right", adapter: adapter("code", "C:/r/a.rs") }];
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("quire:code-command", on);
    await saveFocused("save");
    window.removeEventListener("quire:code-command", on);
    expect(seen).toEqual([{ cmd: "save", key: "key:C:/r/a.rs" }]);
  });
});

