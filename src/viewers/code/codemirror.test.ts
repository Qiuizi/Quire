import { describe, expect, it } from "vitest";
import { languageSupport } from "./CodeMirrorEditor";

describe("G CodeMirror language mapping", () => {
  it("maps code_detect languages to CM language packs", () => {
    for (const l of ["rust", "python", "javascript", "typescript", "json", "html", "css", "xml", "sql", "markdown"]) {
      expect(languageSupport(l)).not.toBeNull();
    }
    expect(languageSupport("plaintext")).toBeNull();
  });
});
