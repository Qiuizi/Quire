import { buildExportHtml, escapeHtml } from "./exportHtml";

export interface ExportSheet {
  name: string;
  rows: string[][];
  /** Number of leading rows kept in <thead> and repeated on every printed page (0 = no repeated header). */
  headerRows?: number;
}

function renderSheetTable(sheet: ExportSheet): string {
  const rows = sheet.rows;
  if (!rows.length) return `<p class="sheet-empty">（空工作表）</p>`;
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const headerCount = Math.max(0, Math.min(rows.length, Math.floor(sheet.headerRows ?? 1)));
  const cellRow = (r: string[], tag: "th" | "td", idx: number) => {
    const tds: string[] = [];
    for (let c = 0; c < cols; c += 1) tds.push(`<${tag}>${escapeHtml(r[c] ?? "")}</${tag}>`);
    return `<tr data-row="${idx}">${tds.join("")}</tr>`;
  };
  const thead = headerCount > 0 ? `<thead>${rows.slice(0, headerCount).map((r, i) => cellRow(r, "th", i)).join("")}</thead>` : "";
  const tbody = rows.slice(headerCount).map((r, i) => cellRow(r, "td", i + headerCount)).join("");
  return `<table>${thead}<tbody>${tbody}</tbody></table>`;
}

export function sheetsToHtml(title: string, sheets: ExportSheet[], selected?: number[] | null): string {
  const wanted = selected?.length ? sheets.filter((_, i) => selected.includes(i)) : sheets;
  const body = wanted.map((s, idx) => {
    return `<section class="sheet-section${idx > 0 ? " sheet-break" : ""}"><h2>${escapeHtml(s.name)}</h2>${renderSheetTable(s)}</section>`;
  }).join("\n");
  return buildExportHtml({ title, bodyHtml: body });
}

export function csvToSheet(name: string, csv: string): ExportSheet {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (q) { if (ch === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return { name, rows, headerRows: 1 };
}
