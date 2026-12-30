import { describe, expect, it } from "vitest";
import { blockedPillText, classifyLink } from "./HtmlViewer";
import { contractKind, canonicalKind } from "../../lib/kind";

describe("F safe HTML preview helpers", () => {
  it("renders blocked pill only for non-zero counts", () => {
    expect(blockedPillText({ blockedExternal: [], strippedScripts: 0 })).toBe("");
    expect(blockedPillText({ blockedExternal: ["https://a.test/x.js"], strippedScripts: 0 })).toBe("已屏蔽 1 个外部资源");
    expect(blockedPillText({ blockedExternal: [], strippedScripts: 3 })).toBe("已移除脚本");
    expect(blockedPillText({ blockedExternal: ["a", "b"], strippedScripts: 2 })).toBe("已屏蔽 2 个外部资源 · 已移除脚本");
  });
  it("classifies links and normalizes local paths", () => {
    expect(classifyLink("#sec", "C:\\docs\\a.html").kind).toBe("anchor");
    expect(classifyLink("https://example.com", "C:\\docs\\a.html").kind).toBe("external");
    expect(classifyLink("mailto:a@b.c", "C:\\docs\\a.html").kind).toBe("external");
    expect(classifyLink("sub/b.html", "C:\\docs\\a.html")).toEqual({ kind: "local", target: "C:\\docs\\sub\\b.html" });
  });
  it("routes .html/.htm to html kind", () => {
    expect(contractKind("html")).toBe("html");
    expect(contractKind("htm")).toBe("html");
    expect(canonicalKind("html")).toBe("html");
  });
});


