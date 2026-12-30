import { buildExportHtml, escapeHtml } from "./exportHtml";

export interface ExportSheet { name: string; rows: string[][]; }
export function sheetsToHtml(title: string, sheets: ExportSheet[], selected?: number[] | null): string {
  const wanted = selected?.length ? sheets.filter((_, i) => selected.includes(i)) : sheets;
  const body = wanted.map((s, idx) => {
    const rows = s.rows.map((r, i) => `<tr>${r.map((c) => i === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("");
    return `<section class="sheet-section${idx > 0 ? " sheet-break" : ""}"><h2>${escapeHtml(s.name)}</h2><table>${rows ? `<thead>${rows.split("</tr>")[0]}</tr></thead><tbody>${rows.split("</tr>").slice(1).join("</tr>")}</tbody>` : ""}</table></section>`;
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
  return { name, rows };
}
