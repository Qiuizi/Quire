import { describe, expect, it } from "vitest";
import {
  ASSOCIABLE, ASSOCIABLE_GROUPS, CODE_ASSOCIABLE_EXTENSIONS, defaultAssociableSelected,
  groupSelectionState, loadAssociableSelected,
} from "./kind";

function storageWith(value: string | null) {
  return { getItem: (k: string) => (k === "quire.types.v1" ? value : null) };
}

describe("E grouped default-app onboarding", () => {
  it("defaults to pdf/docx/pptx/md only", () => {
    const s = defaultAssociableSelected();
    expect(Object.keys(s).filter((k) => s[k]).sort()).toEqual(["docx", "md", "pdf", "pptx"]);
    expect(s.xlsx).toBe(false);
    expect(s.epub).toBe(false);
    expect(s.code).toBe(false);
    expect(ASSOCIABLE).toContain("html");
    expect(ASSOCIABLE).toContain("csv");
    expect(ASSOCIABLE).toContain("epub");
    expect(ASSOCIABLE).toContain("code");
  });
  it("loads legacy quire.types.v1 and leaves new keys unchecked", () => {
    const s = loadAssociableSelected(storageWith(JSON.stringify(["pdf", "txt"])));
    expect(s.pdf).toBe(true);
    expect(s.txt).toBe(true);
    expect(s.docx).toBe(false);
    expect(s.csv).toBe(false);
    expect(s.code).toBe(false);
    expect(s.epub).toBe(false);
  });
  it("falls back to defaults when legacy setting missing/empty", () => {
    expect(loadAssociableSelected(storageWith(null)).pdf).toBe(true);
    expect(loadAssociableSelected(storageWith("[]")).md).toBe(true);
  });
  it("group tri-state and code expansion exclude html/htm", () => {
    const docs = ASSOCIABLE_GROUPS.find((g) => g.id === "documents")!;
    const sel = { pdf: true, docx: true, pptx: true, xlsx: false };
    expect(groupSelectionState(docs, sel)).toBe("indeterminate");
    sel.xlsx = true;
    expect(groupSelectionState(docs, sel)).toBe("checked");
    expect(groupSelectionState(docs, {})).toBe("unchecked");
    expect(CODE_ASSOCIABLE_EXTENSIONS).not.toContain("html");
    expect(CODE_ASSOCIABLE_EXTENSIONS).not.toContain("htm");
    expect(CODE_ASSOCIABLE_EXTENSIONS).toContain("rs");
  });
});
