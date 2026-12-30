import { describe, expect, it } from "vitest";
import { canonicalKind, contractKind } from "./kind";
import { filterAndSortItems, libraryKindMatches } from "../library/model";

describe("A sidebar kind normalization", () => {
  it("normalizes backend and legacy kinds", () => {
    expect(canonicalKind("md")).toBe("markdown");
    expect(canonicalKind("markdown")).toBe("markdown");
    expect(canonicalKind("mdown")).toBe("markdown");
    expect(canonicalKind("mkd")).toBe("markdown");
    expect(canonicalKind("txt")).toBe("text");
    expect(canonicalKind("text")).toBe("text");
    expect(canonicalKind("log")).toBe("text");
    expect(canonicalKind("tsv")).toBe("csv");
    expect(canonicalKind("csv")).toBe("csv");
    expect(canonicalKind("rs")).toBe("code");
    expect(canonicalKind("image")).toBe("image");
    expect(canonicalKind("html")).toBe("html");
    expect(canonicalKind("image")).toBe("image");
  });
  it("matches markdown/text counts and legacy categories", () => {
    expect(libraryKindMatches("markdown", "md")).toBe(true);
    expect(libraryKindMatches("md", "markdown")).toBe(true);
    expect(libraryKindMatches("text", "txt")).toBe(true);
    expect(libraryKindMatches("tsv", "csv")).toBe(true);
    expect(libraryKindMatches("html", "code")).toBe(true);
    expect(libraryKindMatches("html", "markdown")).toBe(false);
    expect(libraryKindMatches("image", "image")).toBe(true);
  });
  it("filters legacy kind:md and kind:txt categories", () => {
    const items = [
      { path: "a.md", name: "a.md", kind: "markdown", size: 1, dir: "", at: 1, favorite: false, open: false },
      { path: "b.txt", name: "b.txt", kind: "text", size: 1, dir: "", at: 1, favorite: false, open: false },
      { path: "c.png", name: "c.png", kind: "image", size: 1, dir: "", at: 1, favorite: false, open: false },
    ];
    expect(filterAndSortItems(items, { category: "kind:md", query: "", sort: "recent" }).map((x) => x.path)).toEqual(["a.md"]);
    expect(filterAndSortItems(items, { category: "kind:txt", query: "", sort: "recent" }).map((x) => x.path)).toEqual(["b.txt"]);
    expect(filterAndSortItems(items, { category: "kind:markdown", query: "", sort: "recent" }).length).toBe(1);
  });
});

