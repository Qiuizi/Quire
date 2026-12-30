import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  xlsxEditOpen: vi.fn(),
  xlsxEditClose: vi.fn(async () => undefined),
  xlsxRecalculate: vi.fn(),
  xlsxRecalcErrors: vi.fn(async () => ({ total: 0, items: [] })),
  xlsxFunctionCatalog: vi.fn(async () => []),
}));
vi.mock("../../services/ipcM2", () => ({ ipcM2: mocks }));

import { adoptRecalcSession, ensureRecalcSession, getRecalcState, recalcXlsx, subscribeRecalcResult } from "./xlsxRecalcStore";

describe("XLSX recalc store session and changed cells", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it("adopts the edit session and does not open a second session, and closes a replaced one", () => {
    adoptRecalcSession("t-adopt", "s-edit", 3);
    adoptRecalcSession("t-adopt", "s-edit-2", 3);
    expect(getRecalcState("t-adopt").sessionId).toBe("s-edit-2");
    expect(mocks.xlsxEditClose).toHaveBeenCalledWith("s-edit");
    return expect(ensureRecalcSession("t-adopt", 1, 1)).resolves.toBeUndefined().then(() => {
      expect(mocks.xlsxEditOpen).not.toHaveBeenCalled();
      expect(getRecalcState("t-adopt").sessionId).toBe("s-edit-2");
    });
  });
  it("stores changedCells after recalc and notifies subscribers", async () => {
    adoptRecalcSession("t-recalc", "s-edit", 2);
    const seen: unknown[] = [];
    const off = subscribeRecalcResult("t-recalc", (r) => seen.push(r));
    const changed = [{ sheetIndex: 0, address: "D2", valueType: "number", value: 12, display: "12" }];
    mocks.xlsxRecalculate.mockResolvedValue({
      status: "done", sessionRevision: 2, formulaCount: 2, changedCount: 1, errorCount: 0, circularCount: 0, unsupportedCount: 0, unsupportedFunctions: [], durationMs: 3, changedCells: changed,
    });
    await recalcXlsx("t-recalc");
    expect(mocks.xlsxRecalculate).toHaveBeenCalledWith("s-edit", null, expect.stringMatching(/^recalc-/));
    expect(getRecalcState("t-recalc").changedCells).toEqual(changed);
    expect(seen.length).toBe(1);
    expect(getRecalcState("t-recalc").summary?.status).toBe("done");
    off();
  });
});
