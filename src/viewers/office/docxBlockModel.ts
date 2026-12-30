import type { DocxBlock, DocxHyperlink } from "../../services/contractM3";

/**
 * v0.4.0: paragraphs whose only read-only reason is `hyperlink` are editable
 * (link text itself is rendered non-editable and guarded by the backend).
 * Table cells stay read-only and are rendered as a real table grid by DocxEditor.
 */
export function docxBlockEditable(block: DocxBlock): boolean {
  if (block.kind === "tableCell") return false;
  if (block.editable) return true;
  return block.readOnlyReasons.length > 0 && block.readOnlyReasons.every((r) => r === "hyperlink");
}

export interface DocxTextSegment {
  text: string;
  link?: DocxHyperlink;
}

/** Split a paragraph's text into plain and linked segments (char offsets are Unicode scalar based). */
export function docxTextSegments(block: Pick<DocxBlock, "text" | "hyperlinks">): DocxTextSegment[] {
  const chars = Array.from(block.text ?? "");
  const links = [...(block.hyperlinks ?? [])]
    .map((link) => ({
      link,
      start: Math.max(0, Math.min(chars.length, link.charStart)),
      end: Math.max(0, Math.min(chars.length, link.charEnd)),
    }))
    .filter((x) => x.end > x.start)
    .sort((a, b) => a.start - b.start);
  if (!links.length) return block.text ? [{ text: block.text }] : [];
  const out: DocxTextSegment[] = [];
  let pos = 0;
  for (const { link, start, end } of links) {
    if (start < pos) continue;
    if (start > pos) out.push({ text: chars.slice(pos, start).join("") });
    out.push({ text: chars.slice(start, end).join(""), link });
    pos = end;
  }
  if (pos < chars.length) out.push({ text: chars.slice(pos).join("") });
  return out;
}
