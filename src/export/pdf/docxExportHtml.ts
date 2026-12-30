import { buildExportHtml, escapeHtml } from "./exportHtml";
import type { DocxBlock, DocxHyperlink } from "../../services/contractM3";

function renderInline(text: string, hyperlinks?: DocxHyperlink[] | null): string {
  if (!hyperlinks?.length) return escapeHtml(text);
  let out = "";
  let pos = 0;
  for (const h of hyperlinks) {
    const start = Math.max(0, Math.min(text.length, h.charStart));
    const end = Math.max(start, Math.min(text.length, h.charEnd));
    out += escapeHtml(text.slice(pos, Math.min(text.length, start)));
    const linkText = escapeHtml(text.slice(Math.min(text.length, start), end));
    out += h.target.kind === "external"
      ? `<a href="${escapeHtml(h.target.url)}">${linkText}</a>`
      : `<span class="docx-anchor">${linkText}</span>`;
    pos = end;
  }
  out += escapeHtml(text.slice(pos));
  return out;
}

function renderTableGroup(cells: DocxBlock[]): string {
  const rows = new Map<number, Map<number, DocxBlock>>();
  let maxCol = 0;
  for (const b of cells) {
    const t = b.table;
    if (!t) continue;
    let row = rows.get(t.row);
    if (!row) { row = new Map(); rows.set(t.row, row); }
    row.set(t.col, b);
    maxCol = Math.max(maxCol, t.col);
  }
  const rowKeys = [...rows.keys()].sort((a, b) => a - b);
  const body = rowKeys.map((rk) => {
    const row = rows.get(rk)!;
    const tds: string[] = [];
    for (let c = 0; c <= maxCol; c += 1) {
      const cell = row.get(c);
      const content = cell ? renderInline(cell.text, cell.hyperlinks) : "";
      tds.push(`<td>${content || "&nbsp;"}</td>`);
    }
    return `<tr>${tds.join("")}</tr>`;
  }).join("\n");
  return `<table class="docx-table"><tbody>${body}</tbody></table>`;
}

/** Render DOCX edit blocks (the project's existing DOCX HTML model) as print/export HTML. */
export function docxBlocksToHtml(title: string, blocks: DocxBlock[], includeAnnotations = false): string {
  const out: string[] = [];
  const counters = new Map<string, number>();
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.kind === "tableCell" && b.table) {
      const tableIndex = b.table.tableIndex;
      const group: DocxBlock[] = [];
      while (i < blocks.length && blocks[i].kind === "tableCell" && blocks[i].table?.tableIndex === tableIndex) {
        group.push(blocks[i]);
        i += 1;
      }
      i -= 1;
      out.push(renderTableGroup(group));
      continue;
    }
    const inline = renderInline(b.text, b.hyperlinks);
    if (b.kind === "heading" && b.headingLevel) {
      const level = Math.min(6, Math.max(1, b.headingLevel));
      out.push(`<h${level}>${inline || "&nbsp;"}</h${level}>`);
      continue;
    }
    if (b.list) {
      const level = Math.max(0, Math.min(6, b.list.level ?? 0));
      const cls = `docx-list-item docx-list-level-${level}`;
      if (b.list.listKind === "numbered") {
        const next = (counters.get(b.list.numId) ?? 0) + 1;
        counters.set(b.list.numId, next);
        out.push(`<p class="${cls}">${next}. ${inline || "&nbsp;"}</p>`);
      } else {
        out.push(`<p class="${cls}">• ${inline || "&nbsp;"}</p>`);
      }
      continue;
    }
    out.push(`<p>${inline || "&nbsp;"}</p>`);
  }
  return buildExportHtml({ title, bodyHtml: out.join("\n"), includeAnnotations });
}

export function markdownExportHtml(title: string, md: string, annotations: Parameters<typeof buildExportHtml>[0]["annotations"] = [], includeAnnotations = false): string {
  return buildExportHtml({ title, bodyHtml: markdownToSimpleHtmlSafe(md), annotations, includeAnnotations });
}

function markdownToSimpleHtmlSafe(md: string): string {
  // Kept for markdown-only sources; DOCX/XLSX must never fall back to text extraction.
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");
}
