import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (_path: string, _protocol?: string) => "http://quire-asset.localhost/",
}));

import { imageAssetUrl, resolveImageSrc } from "./assetProtocol";

describe("image asset URL resolution (P0 double-prefix regression)", () => {
  it("leaves absolute quire-asset URLs untouched", () => {
    const abs = "http://quire-asset.localhost/image/17/1/display";
    expect(imageAssetUrl(abs)).toBe(abs);
    expect(resolveImageSrc(abs)).toBe(abs);
    expect(resolveImageSrc("quire-asset://localhost/image/17/1/thumb?size=96")).toBe("quire-asset://localhost/image/17/1/thumb?size=96");
  });

  it("repairs a URL that was previously prefixed into the path", () => {
    const broken = "http://quire-asset.localhost/http%3A//quire-asset.localhost/image/17/1/display";
    expect(imageAssetUrl(broken)).toBe("http://quire-asset.localhost/image/17/1/display");
  });

  it("prefixes relative B12 image routes exactly once and keeps query", () => {
    expect(imageAssetUrl("/image/17/1/frame/0")).toBe("http://quire-asset.localhost/image/17/1/frame/0");
    expect(imageAssetUrl("image/17/1/thumb?size=96")).toBe("http://quire-asset.localhost/image/17/1/thumb?size=96");
    expect(resolveImageSrc(null)).toBe("");
  });

  it("passes local blob URLs through untouched for library image thumbnails", () => {
    expect(resolveImageSrc("blob:http://tauri.localhost/abc")).toBe("blob:http://tauri.localhost/abc");
  });
});
