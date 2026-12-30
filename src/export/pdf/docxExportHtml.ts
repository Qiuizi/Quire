import { buildExportHtml, escapeHtml, markdownToSimpleHtml } from "./exportHtml";
import type { DocxBlock } from "../../services/contractM3";

export function docxBlocksToHtml(title: string, blocks: DocxBlock[], includeAnnotations = false): string {
  const body = blocks.map((b) => {
    const t = escapeHtml(b.text);
    if (b.kind === "heading" && b.headingLevel) return `<h${Math.min(6, b.headingLevel)}>${t}</h${Math.min(6, b.headingLevel)}>`;
    if (b.list?.listKind === "numbered") return `<p class="docx-list-item">1. ${t}</p>`;
    if (b.list?.listKind === "bullet") return `<p class="docx-list-item">• ${t}</p>`;
    if (b.hyperlinks?.length) {
      let out = "", pos = 0;
      for (const h of b.hyperlinks) {
        const end = Math.min(b.text.length, h.charEnd);
        out += escapeHtml(b.text.slice(pos, Math.min(b.text.length, h.charStart)));
        const linkText = escapeHtml(b.text.slice(Math.min(b.text.length, h.charStart), end));
        out += h.target.kind === "external" ? `<a href="${escapeHtml(h.target.url)}">${linkText}</a>` : `<span>${linkText}</span>`;
        pos = end;
      }
      out += escapeHtml(b.text.slice(pos));
      return `<p>${out}</p>`;
    }
    return `<p>${t || "&nbsp;"}</p>`;
  }).join("\n");
  return buildExportHtml({ title, bodyHtml: body, includeAnnotations });
}
export function markdownExportHtml(title: string, md: string, annotations: Parameters<typeof buildExportHtml>[0]["annotations"] = [], includeAnnotations = false): string {
  return buildExportHtml({ title, bodyHtml: markdownToSimpleHtml(md), annotations, includeAnnotations });
}

