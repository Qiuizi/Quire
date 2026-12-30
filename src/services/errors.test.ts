import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("extracts real messages from plain backend error objects", () => {
    expect(errorMessage({ code: "INVALID_ARGUMENT", message: "DOCX 会话已打开", retryable: false })).toBe("DOCX 会话已打开");
    expect(errorMessage({ code: "DOCX_READ_ONLY_NODE", message: "段落 3 含只读复杂节点" })).toBe("段落 3 含只读复杂节点");
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("text")).toBe("text");
    expect(errorMessage({})).not.toBe("[object Object]");
  });
});
