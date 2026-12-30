import { describe, expect, it } from "vitest";
import { beginSelectionEcho, bumpSelectionFocusEpoch, clearAllSelectionEchoes, commitSelectionEcho, currentFocusEpoch, getSelectionEcho } from "./selectionEcho";

function fakeSelection(node: Node, a = 0, f = 0) {
  return { anchorNode: node, anchorOffset: a, focusNode: node, focusOffset: f } as unknown as Selection;
}
const info = { text: "hi", rects: [{ left: 0, top: 0, width: 10, height: 10 }] } as never;

describe("D selection echo guard", () => {
  it("commits atomically per tab and rejects host mismatch/stale focus", () => {
    clearAllSelectionEchoes();
    const nodeA = document.createTextNode("a");
    const nodeB = document.createTextNode("b");
    const selA = fakeSelection(nodeA);
    const tA = beginSelectionEcho("tab-a", selA);
    expect(commitSelectionEcho("tab-a", tA, selA, "tab-b", info)).toBe(false);
    expect(commitSelectionEcho("tab-a", tA, selA, "tab-a", info)).toBe(true);
    expect(getSelectionEcho("tab-a")).toBe(info);
    expect(getSelectionEcho("tab-b")).toBeNull();
    const selB = fakeSelection(nodeB);
    const tB = beginSelectionEcho("tab-b", selB);
    expect(commitSelectionEcho("tab-b", tB, selB, "tab-b", info)).toBe(true);
    expect(getSelectionEcho("tab-a")).toBe(info);
    expect(getSelectionEcho("tab-b")).toBe(info);
    const before = currentFocusEpoch();
    const pending = beginSelectionEcho("tab-a", selA);
    bumpSelectionFocusEpoch();
    expect(currentFocusEpoch()).toBe(before + 1);
    expect(commitSelectionEcho("tab-a", pending, selA, "tab-a", info)).toBe(false);
    expect(commitSelectionEcho("tab-a", tA, selA, "tab-a", info)).toBe(false);
  });
});
