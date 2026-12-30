import { describe, expect, it } from "vitest";
import { blockedPillText, classifyLink, htmlFrameRenderMode, injectBaseHref, linkConfirmMessage } from "./HtmlViewer";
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
  it("routes .html/.htm to html kind and image extensions to image kind", () => {
    expect(contractKind("html")).toBe("html");
    expect(contractKind("htm")).toBe("html");
    expect(canonicalKind("html")).toBe("html");
    for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp"]) expect(canonicalKind(ext)).toBe("image");
  });
  it("injects a base href so srcDoc previews keep relative resources working", () => {
    const html = injectBaseHref("<!doctype html><html><head><meta charset='utf-8'></head><body><img src='a.png'></body></html>", "http://quire-asset.localhost/html/1/1");
    expect(html).toContain('<head><base href="http://quire-asset.localhost/html/1/1">');
    expect(injectBaseHref("<p>x</p>", "http://quire-asset.localhost/html/1/1")).toBe('<base href="http://quire-asset.localhost/html/1/1"><p>x</p>');
    const existing = '<html><head><base href="/x/"></head></html>';
    expect(injectBaseHref(existing, "http://quire-asset.localhost/html/1/1")).toBe(existing);
  });
  it("never falls back to a cross-origin iframe when Tauri preview fetch fails and builds confirm text", () => {
    expect(htmlFrameRenderMode("http://quire-asset.localhost/html/1/1", null, true, false)).toBe("loading");
    expect(htmlFrameRenderMode("http://quire-asset.localhost/html/1/1", null, true, true)).toBe("error");
    expect(htmlFrameRenderMode("http://quire-asset.localhost/html/1/1", "<p>x</p>", true, false)).toBe("srcdoc");
    expect(htmlFrameRenderMode("about:blank", null, false, false)).toBe("url");
    expect(linkConfirmMessage({ kind: "external", target: "https://example.com" })).toContain("https://example.com");
    expect(linkConfirmMessage({ kind: "local", target: "C:\\docs\\b.html" })).toContain("本地文件");
  });
});


