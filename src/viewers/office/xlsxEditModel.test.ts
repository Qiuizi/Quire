import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  xlsxEditOpen: vi.fn(),
  xlsxEditClose: vi.fn(async () => undefined),
  xlsxReadWindow: vi.fn(),
  xlsxCellGet: vi.fn(),
  xlsxApplyPatches: vi.fn(),
  xlsxRecalculate: vi.fn(),
  xlsxRecalcErrors: vi.fn(async () => ({ total: 0, items: [] })),
  xlsxFunctionCatalog: vi.fn(async () => []),
  draftGet: vi.fn(async () => null),
  draftPut: vi.fn(async () => undefined),
  draftDelete: vi.fn(async () => undefined),
  documentResolve: vi.fn(async () => ({ docKey: "dk", path: "D:\\a.xlsx", title: "a.xlsx" })),
  watchDocument: vi.fn(async () => undefined),
}));
vi.mock("../../services/ipcM2", () => ({
  ipcM2: {
    xlsxEditOpen: mocks.xlsxEditOpen,
    xlsxEditClose: mocks.xlsxEditClose,
    xlsxReadWindow: mocks.xlsxReadWindow,
    xlsxCellGet: mocks.xlsxCellGet,
    xlsxApplyPatches: mocks.xlsxApplyPatches,
    xlsxRecalculate: mocks.xlsxRecalculate,
    xlsxRecalcErrors: mocks.xlsxRecalcErrors,
    xlsxFunctionCatalog: mocks.xlsxFunctionCatalog,
    draftGet: mocks.draftGet,
    draftPut: mocks.draftPut,
    draftDelete: mocks.draftDelete,
    documentResolve: mocks.documentResolve,
    watchDocument: mocks.watchDocument,
  },
}));
vi.mock("../../services/system", () => ({ isTauri: true, pickSavePath: vi.fn() }));

import { getXlsxState, refreshRecalcOverrideCells, setXlsxEditing } from "./xlsxEditModel";

const adapter = (tabId: string) => ({
  tabId, docId: 7, rev: 1, path: "D:\\a.xlsx",
  handle: { docId: 7, rev: 1 },
  subscribe: () => () => undefined,
});

describe("XLSX edit model override persistence after recalc", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.xlsxEditOpen.mockResolvedValue({
      sessionId: "s-edit", fingerprint: "fp", sheets: [{ name: "Sheet1", rowCount: 8, columnCount: 4, hidden: false }],
      warnings: [], overwriteRecommended: true, editable: true, readOnlyReason: null, formulaCount: 2,
    });
    mocks.xlsxCellGet.mockResolvedValue({ address: "B2", valueType: "number", value: 6, display: "6", formula: "6", style: null });
    mocks.xlsxReadWindow.mockImplementation(async (_sid: number, _sheet: number, rowStart: number, rowCount: number) => ({
      rowStart, rowCount, colStart: 1, colCount: 4,
      cells: Array.from({ length: rowCount }, (_, r) => {
        const row = rowStart + r + 1;
        return [1, 2, 3, 4].map((c) => {
          if (row === 2 && c === 2) return { address: "B2", valueType: "number", value: 6, display: "6", formula: null, style: null, recalcState: "recalculated" };
          if (row === 2 && c === 4) return { address: "D2", valueType: "number", value: 12, display: "12", formula: "=B2*2", style: null, recalcState: "recalculated" };
          if (row === 8 && c === 4) return { address: "D8", valueType: "error", value: "#DIV/0!", display: "#DIV/0!", formula: "=1/0", style: null, recalcState: "recalculated", error: "#DIV/0!" };
          return { address: `${String.fromCharCode(64 + c)}${row}`, valueType: "empty", value: null, display: "", formula: null, style: null };
        });
      }),
    }));
  });

  it("keeps recalculated D2/D8 and B2 overrides and updates the active cell", async () => {
    await setXlsxEditing("tab-refresh", true, adapter("tab-refresh") as never);
    if (!getXlsxState("tab-refresh").session) throw new Error(`no session: ${getXlsxState("tab-refresh").errorMsg}`);
    expect(getXlsxState("tab-refresh").session?.sessionId).toBe("s-edit");
    await refreshRecalcOverrideCells("tab-refresh");
    const st = getXlsxState("tab-refresh");
    expect(st.overrideCells["0:D2"]?.display).toBe("12");
    expect(st.overrideCells["0:D2"]?.recalcState).toBe("recalculated");
    expect(st.overrideCells["0:D8"]?.valueType).toBe("error");
    expect(st.overrideCells["0:B2"]?.display).toBe("6");
    expect(st.activeCell).toBe("A1");
    expect(st.overrideCells["0:D2"]?.formula).toBe("=B2*2");
  });
});
