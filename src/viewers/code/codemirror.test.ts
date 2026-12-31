import { describe, expect, it } from "vitest";
import { languageSupport, shouldRemeasureCodeMirror } from "./CodeMirrorEditor";

describe("G CodeMirror language mapping", () => {
  it("maps code_detect languages to CM language packs", () => {
    for (const l of ["rust", "python", "javascript", "typescript", "json", "html", "css", "xml", "sql", "markdown"]) {
      expect(languageSupport(l)).not.toBeNull();
    }
    expect(languageSupport("plaintext")).toBeNull();
  });

  it("requests a CodeMirror re-measure when the split pane changes size (but ignores zero/hidden sizes)", () => {
    expect(shouldRemeasureCodeMirror(521, 754, 360, 754)).toBe(true);
    expect(shouldRemeasureCodeMirror(521, 754, 521, 600)).toBe(true);
    expect(shouldRemeasureCodeMirror(521, 754, 521, 754)).toBe(false);
    expect(shouldRemeasureCodeMirror(0, 0, 0, 754)).toBe(false);
    expect(shouldRemeasureCodeMirror(521, 754, 0, 0)).toBe(false);
  });
});
