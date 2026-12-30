import { describe, expect, it } from "vitest";
import { allowedLinkScheme, buildRemoveLinkPatch, buildSetLinkPatch, hyperlinkAt, linkTextForRange, normalizeRange, validateLinkAddress } from "./docxLinkActions";
import type { DocxBlock } from "../../services/contractM3";

const block = { paragraphIndex: 1, kind: "paragraph", headingLevel: null, styleId: null, text: "hello world", textHash: "hash", table: null, editable: true, readOnlyReasons: [], runs: [], hyperlinks: [{ charStart: 6, charEnd: 11, target: { kind: "external", url: "https://example.com" } }] } as DocxBlock;

describe("I DOCX hyperlink editing", () => {
  it("validates schemes immediately and rejects unsupported protocols", () => {
    expect(allowedLinkScheme("https://example.com/a")).toBe(true);
    expect(allowedLinkScheme("http://example.com")).toBe(true);
    expect(allowedLinkScheme("mailto:a@b.com")).toBe(true);
    expect(allowedLinkScheme("javascript:alert(1)")).toBe(false);
    expect(allowedLinkScheme("file:///C:/x")).toBe(false);
    expect(validateLinkAddress(" ftp://example.com ").ok).toBe(false);
  });
  it("builds setHyperlink/removeHyperlink patches and resolves links", () => {
    expect(normalizeRange(9, 2, 11)).toEqual({ charStart: 2, charEnd: 9 });
    expect(linkTextForRange(block.text, 6, 11)).toBe("world");
    expect(hyperlinkAt(block, 7)?.target).toEqual({ kind: "external", url: "https://example.com" });
    expect(hyperlinkAt(block, 2)).toBeNull();
    expect(buildSetLinkPatch(block, 0, 5, { kind: "anchor", bookmark: "sec1" })).toMatchObject({ type: "setHyperlink", paragraphIndex: 1, charStart: 0, charEnd: 5, target: { kind: "anchor", bookmark: "sec1" } });
    expect(buildRemoveLinkPatch(block, 6, 11)).toMatchObject({ type: "removeHyperlink", charStart: 6, charEnd: 11 });
  });
});
