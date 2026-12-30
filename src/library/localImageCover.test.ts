import { describe, expect, it } from "vitest";
import { localImagePreview } from "./localImageCover";

describe("library local image covers", () => {
  it("builds an image preview from a local thumbnail so recent items without docKey show real covers", () => {
    const preview = localImagePreview(undefined, "blob:http://tauri.localhost/thumb-1");
    expect(preview.kind).toBe("image");
    expect(preview.coverUrl).toBe("blob:http://tauri.localhost/thumb-1");
    expect(preview.docKey).toBe("");
    expect(localImagePreview("abc", "blob:x").docKey).toBe("abc");
  });
});
