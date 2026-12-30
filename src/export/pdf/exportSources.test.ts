import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  docxReadBlocks: vi.fn(),
  docxEditOpen: vi.fn(),
  docxEditClose: vi.fn(),
  xlsxEditOpen: vi.fn(),
  xlsxEditClose: vi.fn(),
  xlsxReadWindow: vi.fn(),
  xlsxGetView: vi.fn(),
}));
const { docxReadBlocks, docxEditOpen, docxEditClose, xlsxEditOpen, xlsxEditClose, xlsxReadWindow, xlsxGetView } = mocks;

vi.mock("../../services/ipcM3", () => ({
  ipcM3: { docxEditOpen: mocks.docxEditOpen, docxEditClose: mocks.docxEditClose, docxReadBlocks: mocks.docxReadBlocks },
}));
vi.mock("../../services/ipcM2", () => ({
  ipcM2: { xlsxEditOpen: mocks.xlsxEditOpen, xlsxEditClose: mocks.xlsxEditClose, xlsxReadWindow: mocks.xlsxReadWindow },
}));
vi.mock("../../services/ipcV040", () => ({
  ipcV040: { xlsxGetView: mocks.xlsxGetView },
}));
vi.mock("../../stores/docxEditStore", () => ({
  getDocxEdit: () => ({ active: false, blocks: [], activeTabId: null }),
}));

import { loadDocxBlocksForExport, loadXlsxExportSheets } from "./exportSources";

const baseBlock = { headingLevel: null, styleId: null, textHash: "h", editable: true, readOnlyReasons: [], runs: [] };

beforeEach(() => {
  vi.clearAllMocks();
  docxEditClose.mockResolvedValue(undefined);
  xlsxEditClose.mockResolvedValue(undefined);
});

describe("print/export HTML sources never fall back to raw binary text", () => {
  it("loads all DOCX blocks in pages from a temporary edit session", async () => {
    const mk = (i: number) => ({ ...baseBlock, paragraphIndex: i, kind: "paragraph", text: `P${i}`, table: null });
    docxEditOpen.mockResolvedValue({ sessionId: "dx", blockCount: 250 });
    docxReadBlocks
      .mockImplementationOnce(async (_sid: string, start: number, count: number) => ({ start, blocks: Array.from({ length: count }, (_, k) => mk(start + k)) }))
      .mockImplementationOnce(async (_sid: string, start: number, count: number) => ({ start, blocks: Array.from({ length: count }, (_, k) => mk(start + k)) }));
    const blocks = await loadDocxBlocksForExport(1, 1, "tab");
    expect(blocks).toHaveLength(250);
    expect(blocks[0].text).toBe("P0");
    expect(blocks[249].text).toBe("P249");
    expect(docxReadBlocks).toHaveBeenNthCalledWith(1, "dx", 0, 200);
    expect(docxReadBlocks).toHaveBeenNthCalledWith(2, "dx", 200, 50);
    expect(docxEditClose).toHaveBeenCalledWith("dx");
  });

  it("throws when DOCX blocks cannot be obtained", async () => {
    docxEditOpen.mockResolvedValue({ sessionId: "dx", blockCount: 2 });
    docxReadBlocks.mockResolvedValue({ start: 0, blocks: [] });
    await expect(loadDocxBlocksForExport(1, 1, "tab")).rejects.toThrow("DOCX 渲染块为空");
    expect(docxEditClose).toHaveBeenCalledWith("dx");
  });

  it("reads real XLSX cell display values and frozen header rows for all/current sheets", async () => {
    xlsxEditOpen.mockResolvedValue({
      sessionId: "xs",
      sheets: [
        { name: "Sheet1", rowCount: 3, columnCount: 2, hidden: false },
        { name: "Sheet2", rowCount: 1, columnCount: 1, hidden: false },
      ],
    });
    xlsxGetView.mockResolvedValue({ frozen: { rows: 2, cols: 0 }, autoFilter: true, autoFilterRef: "A1:B3" });
    xlsxReadWindow.mockImplementation(async (_sid, sheetIndex: number, r: number, rc: number, c: number, cc: number) => ({
      sheetIndex,
      rowStart: r,
      colStart: c,
      cells: Array.from({ length: rc }, (_, rr) => Array.from({ length: cc }, (_, kc) => ({
        display: sheetIndex === 0 ? `${r + rr + 1}-${c + kc + 1}` : "S2",
      }))),
    }));
    const sheets = await loadXlsxExportSheets(9, 2, { allSheets: true });
    expect(sheets.map((s) => s.name)).toEqual(["Sheet1", "Sheet2"]);
    expect(sheets[0].rows[0]).toEqual(["1-1", "1-2"]);
    expect(sheets[0].rows[2]).toEqual(["3-1", "3-2"]);
    expect(sheets[0].headerRows).toBe(2);
    expect(xlsxEditClose).toHaveBeenCalledWith("xs");

    const current = await loadXlsxExportSheets(9, 2, { allSheets: false, currentSheetName: "Sheet2" });
    expect(current.map((s) => s.name)).toEqual(["Sheet2"]);
  });
});
