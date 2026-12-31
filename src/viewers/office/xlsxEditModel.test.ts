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
import { modelOverlayEntries } from "./xlsxViewOverlayData";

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

  it("keeps the edit model and recalculated overrides available after switching to reading mode", async () => {
    await setXlsxEditing("tab-read-model", true, adapter("tab-read-model") as never);
    expect(getXlsxState("tab-read-model").overrideCells["0:D2"]?.display).toBe("12");
    await setXlsxEditing("tab-read-model", false, adapter("tab-read-model") as never);
    const read = getXlsxState("tab-read-model");
    expect(read.editing).toBe(false);
    expect(read.session?.sessionId).toBe("s-edit");
    expect(read.overrideCells["0:B2"]?.display).toBe("6");
    expect(read.overrideCells["0:D2"]?.display).toBe("12");
    expect(modelOverlayEntries(read.overrideCells, read.changedCells, 0).map((e) => [e.address, e.cell.display]))
      .toEqual(expect.arrayContaining([["B2", "6"], ["D2", "12"]]));
  });

  it("refreshes recalculated cells for every sheet (cross-sheet dependents) and on session open", async () => {
    mocks.xlsxEditOpen.mockResolvedValue({
      sessionId: "s-cross", fingerprint: "fp",
      sheets: [
        { name: "销售", rowCount: 8, columnCount: 4, hidden: false },
        { name: "汇总", rowCount: 2, columnCount: 4, hidden: false },
      ],
      warnings: [], overwriteRecommended: true, editable: true, readOnlyReason: null, formulaCount: 2,
    });
    mocks.xlsxReadWindow.mockImplementation(async (_sid: number, sheet: number, rowStart: number, rowCount: number) => ({
      rowStart, rowCount, colStart: 1, colCount: 4,
      cells: Array.from({ length: rowCount }, (_, r) => {
        const row = rowStart + r + 1;
        return [1, 2, 3, 4].map((c) => {
          if (sheet === 0 && row === 2 && c === 2) return { address: "B2", valueType: "number", value: 7, display: "7", formula: null, style: null, recalcState: "recalculated" };
          if (sheet === 0 && row === 8 && c === 4) return { address: "D8", valueType: "number", value: 98.75, display: "98.75", formula: "=B2*14.107", style: null, recalcState: "recalculated" };
          if (sheet === 1 && row === 1 && c === 2) return { address: "B1", valueType: "number", value: 197.5, display: "197.5", formula: "=销售!D8*2", style: null, recalcState: "recalculated" };
          if (sheet === 1 && row === 2 && c === 2) return { address: "B2", valueType: "error", value: "#NAME?", display: "#NAME?", formula: "=BADFN()", style: null, recalcState: "unsupported", unsupported: true };
          return { address: `${String.fromCharCode(64 + c)}${row}`, valueType: "empty", value: null, display: "", formula: null, style: null };
        });
      }),
    }));
    await setXlsxEditing("tab-cross", true, adapter("tab-cross") as never);
    const st = getXlsxState("tab-cross");
    expect(st.activeSheet).toBe(0);
    // populate on open (before any edit) and include non-active sheet 汇总!B1
    expect(st.overrideCells["0:D8"]?.display).toBe("98.75");
    expect(st.overrideCells["1:B1"]?.display).toBe("197.5");
    expect(st.overrideCells["1:B1"]?.recalcState).toBe("recalculated");
    expect(st.overrideCells["1:B2"]?.unsupported).toBe(true);
    await refreshRecalcOverrideCells("tab-cross");
    expect(getXlsxState("tab-cross").overrideCells["1:B1"]?.display).toBe("197.5");
  });
});
