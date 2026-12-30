import { ipcM2 } from "../../services/ipcM2";
import { ipcM3 } from "../../services/ipcM3";
import { ipcV040 } from "../../services/ipcV040";
import { getDocxEdit } from "../../stores/docxEditStore";
import type { DocxBlock } from "../../services/contractM3";
import type { ExportSheet } from "./sheetExportHtml";

const DOCX_PAGE_SIZE = 200;
const XLSX_MAX_WINDOW_CELLS = 20_000;
const XLSX_MAX_ROWS = 5000;
const XLSX_MAX_COLS = 200;

/** Read all DOCX blocks from an edit session so print/export never falls back to zip bytes. */
export async function readAllDocxBlocksFromSession(sessionId: string, blockCount: number): Promise<DocxBlock[]> {
  const blocks: DocxBlock[] = [];
  const total = Math.max(0, Math.floor(blockCount));
  let start = 0;
  while (start < total) {
    const want = Math.min(DOCX_PAGE_SIZE, total - start);
    const page = await ipcM3.docxReadBlocks(sessionId, start, want);
    const got = page?.blocks?.length ?? 0;
    if (!got) break;
    blocks.push(...page.blocks);
    start += got;
  }
  return blocks;
}

/** DOCX HTML source: use the active edit session's current content (including applied patches),
 * otherwise read saved blocks via a temporary session. */
export async function loadDocxBlocksForExport(docId: number, rev: number, tabId?: string): Promise<DocxBlock[]> {
  const st = getDocxEdit();
  if (st.active && st.session && (!tabId || !st.activeTabId || st.activeTabId === tabId)) {
    const blocks = await readAllDocxBlocksFromSession(st.session.sessionId, st.session.blockCount);
    if (!blocks.length && st.session.blockCount > 0) throw new Error("DOCX 渲染块为空");
    return blocks;
  }
  const session = await ipcM3.docxEditOpen(docId, rev);
  try {
    const blocks = await readAllDocxBlocksFromSession(session.sessionId, session.blockCount);
    if (!blocks.length && session.blockCount > 0) throw new Error("DOCX 渲染块为空");
    return blocks;
  } finally {
    await ipcM3.docxEditClose(session.sessionId).catch(() => undefined);
  }
}

async function readSheetRows(sessionId: string, sheetIndex: number, rowCount: number, colCount: number): Promise<string[][]> {
  const maxRows = Math.min(Math.max(0, rowCount), XLSX_MAX_ROWS);
  const maxCols = Math.min(Math.max(0, colCount), XLSX_MAX_COLS);
  if (maxRows <= 0 || maxCols <= 0) return [];
  const rows: Array<Array<string | undefined>> = [];
  let width = 0;
  const colsPerChunk = Math.min(maxCols, 100);
  const rowsPerChunk = Math.max(1, Math.floor(XLSX_MAX_WINDOW_CELLS / colsPerChunk));
  for (let r = 0; r < maxRows; r += rowsPerChunk) {
    const rc = Math.min(rowsPerChunk, maxRows - r);
    for (let c = 0; c < maxCols; c += colsPerChunk) {
      const cc = Math.min(colsPerChunk, maxCols - c);
      const win = await ipcM2.xlsxReadWindow(sessionId, sheetIndex, r, rc, c, cc);
      for (let rr = 0; rr < win.cells.length; rr += 1) {
        const target = rows[r + rr] ?? (rows[r + rr] = []);
        const rowCells = win.cells[rr] ?? [];
        for (let k = 0; k < rowCells.length; k += 1) {
          const text = rowCells[k]?.display ?? "";
          if (text !== "") {
            target[c + k] = text;
            width = Math.max(width, c + k + 1);
          }
        }
      }
    }
  }
  while (rows.length > 0) {
    const last = rows[rows.length - 1];
    if (last && last.some((v) => v !== undefined && v !== "")) break;
    rows.pop();
  }
  if (width === 0) return [];
  return rows.map((r) => Array.from({ length: width }, (_, i) => r?.[i] ?? ""));
}

export interface XlsxExportSourceOptions {
  allSheets: boolean;
  currentSheetName?: string | null;
}

/** XLSX sheet data via the existing workbook edit/read session (real cell display values, header + frozen rows). */
export async function loadXlsxExportSheets(docId: number, rev: number, opts: XlsxExportSourceOptions): Promise<ExportSheet[]> {
  if (!Number.isFinite(docId) || rev == null) throw new Error("XLSX 文档未就绪");
  const session = await ipcM2.xlsxEditOpen(docId, rev);
  try {
    const all = session.sheets ?? [];
    if (!all.length) throw new Error("XLSX 工作表列表为空");
    let indices: number[];
    if (opts.allSheets) {
      const visible = all.map((s, i) => ({ s, i })).filter(({ s }) => !s.hidden).map(({ i }) => i);
      indices = visible.length ? visible : all.map((_, i) => i);
    } else {
      const named = opts.currentSheetName ? all.findIndex((s) => s.name === opts.currentSheetName) : -1;
      indices = [named >= 0 ? named : 0];
    }
    const sheets: ExportSheet[] = [];
    for (const idx of indices) {
      const info = all[idx];
      let printTitleRows = 0;
      try {
        const view = await ipcV040.xlsxGetView(docId, rev, idx);
        // Only repeat rows when the workbook defines Print_Titles for this sheet; frozen panes are not headers.
        printTitleRows = Math.max(0, Math.floor(view.printTitleRows ?? 0));
      } catch { /* no view info => no repeated header rows */ }
      const rows = await readSheetRows(session.sessionId, idx, info.rowCount, info.columnCount);
      sheets.push({ name: info.name, rows, headerRows: Math.min(printTitleRows, rows.length) });
    }
    return sheets;
  } finally {
    await ipcM2.xlsxEditClose(session.sessionId).catch(() => undefined);
  }
}
