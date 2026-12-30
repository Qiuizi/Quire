import { describe, expect, it, vi } from "vitest";
import { deleteCodeDraft, getCodeDraft, isInvalidDocKeyError, putCodeDraft } from "./codeDraft";

const KEY = "0123456789abcdef0123456789abcdef";
const draft = { docKey: KEY, content: "changed", baseFingerprint: "fp", encoding: "UTF-8", bom: false, newline: "lf", updatedAt: "now", stale: false };

describe("B code drafts use docKey", () => {
  it("passes docKey to put/get/delete", async () => {
    const api = { draftPut: vi.fn(async () => ({ updatedAt: "now" })), draftGet: vi.fn(async () => draft), draftDelete: vi.fn(async () => undefined) };
    await putCodeDraft(api, KEY, "changed", "fp");
    expect(api.draftPut).toHaveBeenCalledWith(KEY, "changed", "fp");
    expect(await getCodeDraft(api, KEY)).toEqual(draft);
    expect(api.draftGet).toHaveBeenCalledWith(KEY);
    await deleteCodeDraft(api, KEY);
    expect(api.draftDelete).toHaveBeenCalledWith(KEY);
  });
  it("silently degrades invalidDocKey but rejects it in tests predicate", async () => {
    const err = { code: "INVALID_ARGUMENT", details: { reason: "invalidDocKey" } };
    expect(isInvalidDocKeyError(err)).toBe(true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const api = { draftPut: vi.fn(async () => { throw err; }), draftGet: vi.fn(async () => { throw err; }), draftDelete: vi.fn(async () => { throw err; }) };
    await expect(putCodeDraft(api, "C:\\src\\a.rs", "x", "fp")).resolves.toBeUndefined();
    expect(await getCodeDraft(api, "C:\\src\\a.rs")).toBeNull();
    await expect(deleteCodeDraft(api, "C:\\src\\a.rs")).resolves.toBeUndefined();
    expect(api.draftPut).toHaveBeenCalledWith("C:\\src\\a.rs", "x", "fp");
    warn.mockRestore();
  });
});
