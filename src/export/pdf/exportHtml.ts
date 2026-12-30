export const SERIF_STACK = '"Source Serif 4", "Literata", "Noto Serif SC", "SimSun", serif';
export function escapeHtml(s: string): string { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
export interface ExportAnnotation { id: string; quote: string; note?: string | null; color?: string; }
export interface ExportHtmlInput { title: string; bodyHtml: string; includeAnnotations?: boolean; annotations?: ExportAnnotation[]; multiSheet?: boolean; }
export const EXPORT_PRINT_CSS = `
body{font-family:${SERIF_STACK};font-size:10.5pt;line-height:1.6;color:#1d1f24;margin:0;background:#fff}
h1{font-size:18pt;line-height:1.3;break-after:avoid}h2{font-size:14pt;break-after:avoid}h3{font-size:12pt;break-after:avoid}
table{border-collapse:collapse;width:100%}thead{display:table-header-group}tr{break-inside:avoid}th,td{border:1px solid #cfd5df;padding:4pt 6pt;text-align:left}
img{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0;padding-left:10pt;border-left:2pt solid #b9c2d0}
.pdf-annotation{background:rgba(255,221,120,.35);border-bottom:1pt solid #d6a53a}
.pdf-annotation-note{font-size:9pt;color:#555;margin:2pt 0 8pt 12pt}
.sheet-break{break-before:page}
a{color:#1a5fb4;text-decoration:underline}
.docx-list-item{margin:0 0 4pt}
.docx-list-level-1{padding-left:16pt}.docx-list-level-2{padding-left:32pt}.docx-list-level-3{padding-left:48pt}
.docx-table{margin:6pt 0}.sheet-empty{color:#666}
`;
export function renderAnnotationsHtml(annotations: ExportAnnotation[] | undefined): string {
  if (!annotations?.length) return "";
  return annotations.map((a) => `<p class="m3-export-annotation"><mark class="pdf-annotation">${escapeHtml(a.quote)}</mark>${a.note ? `<div class="pdf-annotation-note">批注：${escapeHtml(a.note)}</div>` : ""}</p>`).join("\n");
}
export function buildExportHtml(input: ExportHtmlInput): string {
  const notes = input.includeAnnotations ? renderAnnotationsHtml(input.annotations) : "";
  const body = notes ? `${input.bodyHtml}\n<section class="pdf-annotation-list">${notes}</section>` : input.bodyHtml;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title><style>${EXPORT_PRINT_CSS}</style></head><body>${body}</body></html>`;
}
export function markdownToSimpleHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let html = "", inList = false, inCode = false;
  const inline = (s: string) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
  const closeList = () => { if (inList) { html += "</ul>"; inList = false; } };
  for (const line of lines) {
    if (line.startsWith("```")) { closeList(); if (inCode) { html += "</code></pre>"; inCode = false; } else { html += "<pre><code>"; inCode = true; } continue; }
    if (inCode) { html += `${escapeHtml(line)}\n`; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { closeList(); html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; continue; }
    const li = line.match(/^\s*[-*+]\s+(.*)$/);
    if (li) { if (!inList) { html += "<ul>"; inList = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    closeList();
    if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  closeList(); if (inCode) html += "</code></pre>";
  return html;
}
