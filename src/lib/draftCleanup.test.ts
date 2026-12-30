import { describe, expect, it } from "vitest";
import { DRAFT_RESIDUE_NOTIFIED_KEY, draftResidueNotice } from "./draftCleanup";

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
  };
}

describe("B draft residue cleanup notice", () => {
  it("does not notify when N=0 or only skipped", () => {
    const s = memStorage();
    expect(draftResidueNotice({ migrated: 0, removed: 0, skipped: 2, items: [{ sourcePath: "a", action: "skipped" }] }, s)).toBeNull();
    expect(s.getItem(DRAFT_RESIDUE_NOTIFIED_KEY)).toBeNull();
  });
  it("notifies once with migrated+removed paths", () => {
    const s = memStorage();
    const rep = { migrated: 2, removed: 1, skipped: 5, items: [
      { sourcePath: "C:\\a.md", action: "migrated" as const },
      { sourcePath: "C:\\b.md", action: "removed" as const },
      { sourcePath: "C:\\x.md", action: "migrated" as const },
      { sourcePath: "C:\\skip.md", action: "skipped" as const },
    ] };
    const first = draftResidueNotice(rep, s);
    expect(first?.count).toBe(3);
    expect(first?.message).toBe("已清理 3 个旧版草稿残留");
    expect(first?.paths).toEqual(["C:\\a.md", "C:\\b.md", "C:\\x.md"]);
    expect(draftResidueNotice(rep, s)).toBeNull();
  });
});
