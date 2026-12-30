import { describe, expect, it } from "vitest";
import { categoryLabel, effectiveLibraryKind, filterAndSortItems, libraryKindMatches, mergeLibraryItems, type LibraryItem } from "./model";

const item = (over: Partial<LibraryItem> & { path: string }): LibraryItem => ({
  name: over.path.split("\\").pop() ?? over.path,
  kind: "unknown", size: 0, dir: "D:\\docs", at: 0, favorite: false, open: false,
  ...over,
});

describe("library kind counts and filtering", () => {
  it("derives effective kind from the real extension for stale DB kinds", () => {
    expect(effectiveLibraryKind("text", "D:\\docs\\budget.xlsx")).toBe("xlsx");
    expect(effectiveLibraryKind("unknown", "D:\\img\\first.jpg")).toBe("image");
    expect(effectiveLibraryKind("text", "D:\\img\\shot.PNG")).toBe("image");
    expect(effectiveLibraryKind("unknown", "D:\\deck\\slides.pptx")).toBe("pptx");
    expect(effectiveLibraryKind("text", "D:\\src\\main.rs")).toBe("code");
    expect(effectiveLibraryKind("code", "D:\\src\\main.rs")).toBe("code");
    expect(effectiveLibraryKind("image", "D:\\a.txt")).toBe("image");
    expect(libraryKindMatches("text", "code", "D:\\src\\app.ts")).toBe(true);
    expect(libraryKindMatches("unknown", "image", "D:\\img\\a.webp")).toBe(true);
    expect(libraryKindMatches("image", "image", "D:\\img\\a.webp")).toBe(true);
    expect(libraryKindMatches("text", "image", "D:\\a.txt")).toBe(false);
    expect(libraryKindMatches("xlsx", "code", "D:\\budget.xlsx")).toBe(false);
    expect(categoryLabel("kind:image")).toBe("图片");
    expect(categoryLabel("kind:docx")).toBe("DOCX");
  });

  it("merges truth + local items without double-counting and keeps all five images / pptx", () => {
    const truth = [
      item({ path: "D:\\img\\1.png", kind: "text", at: 100 }),
      item({ path: "D:\\img\\2.png", kind: "unknown", at: 90 }),
      item({ path: "D:\\img\\3.png", kind: "unknown", at: 80 }),
      item({ path: "D:\\img\\4.png", kind: "unknown", at: 70 }),
      item({ path: "D:\\deck\\a.pptx", kind: "unknown", at: 60 }),
      item({ path: "D:\\docs\\a.docx", kind: "docx", at: 50 }),
    ];
    const local = [item({ path: "d:\\img\\5.png", kind: "image", at: 200 })];
    const merged = mergeLibraryItems(truth, local);
    const names = (state: Parameters<typeof filterAndSortItems>[1]) => filterAndSortItems(merged, state).map((x) => x.name);
    expect(names({ category: "kind:image", query: "", sort: "recent" })).toEqual(["5.png", "1.png", "2.png", "3.png", "4.png"]);
    expect(names({ category: "kind:pptx", query: "", sort: "recent" })).toEqual(["a.pptx"]);
    // 27 code docs in truth all remain listed when clicking code; kind filter is local, not sent to backend.
    const code = Array.from({ length: 27 }, (_, i) => item({ path: `D:\\code\\f${i}.ts`, kind: "text" }));
    expect(filterAndSortItems(mergeLibraryItems(code, code.slice(0, 3)), { category: "kind:code", query: "", sort: "recent" }).length).toBe(27);
  });
});
