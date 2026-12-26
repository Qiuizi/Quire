// Deterministic 200-page synthetic PDF for the daynight-v1 long-document
// benchmark. Same generation logic as verification/next-stage/scripts/make-pdf-200.mjs.
// Usage: node make-pdf-200.mjs [out.pdf]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..", "..", "..");

export function makePdf200(out) {
  const pages = 200;
  const objs = new Map();
  const fontId = 3 + pages * 2;
  objs.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  let kids = "";
  for (let i = 0; i < pages; i++) kids += `${3 + i * 2} 0 R `;
  objs.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) {
    const pageId = 3 + i * 2;
    const contentId = pageId + 1;
    objs.set(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const n = i + 1;
    const red = (0.15 + (i % 5) * 0.12).toFixed(2);
    const green = (0.35 + (i % 4) * 0.1).toFixed(2);
    const lines = [];
    lines.push(`${red} ${green} 0.55 rg 48 520 696 44 re f`);
    lines.push(`1 1 1 rg BT /F1 20 Tf 64 534 Td (Quire 200-page benchmark - section ${n}) Tj ET`);
    lines.push(`0 0 0 rg BT /F1 44 Tf 230 400 Td (Page ${n} / ${pages}) Tj ET`);
    lines.push(`0.2 0.2 0.2 rg BT /F1 14 Tf 150 352 Td (Synthetic long document for render cache, navigation and memory measurement.) Tj ET`);
    for (let l = 0; l < 10; l++) {
      lines.push(`0.25 0.25 0.25 rg BT /F1 12 Tf 72 ${300 - l * 22} Td (Line ${l + 1}: the quick brown fox jumps over the lazy dog - page ${n} - ${"lorem ipsum dolor sit amet ".repeat(2)}${l}) Tj ET`);
    }
    lines.push(`0 0 0 RG 2 w 72 70 m 720 70 l S`);
    lines.push(`BT /F1 11 Tf 72 54 Td (Quire synthetic 200-page document - generated offline) Tj ET`);
    const stream = lines.join("\n");
    objs.set(contentId, `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  }
  objs.set(fontId, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const chunks = [];
  let offset = 0;
  const push = (s) => { const b = Buffer.from(s, "latin1"); chunks.push(b); offset += b.length; };
  push("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const offsets = new Array(fontId + 1).fill(0);
  for (let id = 1; id <= fontId; id++) {
    offsets[id] = offset;
    push(`${id} 0 obj\n${objs.get(id)}\nendobj\n`);
  }
  const xrefAt = offset;
  push(`xref\n0 ${fontId + 1}\n`);
  push("0000000000 65535 f \n");
  for (let id = 1; id <= fontId; id++) push(String(offsets[id]).padStart(10, "0") + " 00000 n \n");
  push(`trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  const buf = Buffer.concat(chunks);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buf);
  return { out, bytes: buf.length, pages, objects: fontId };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}`) {
  const out = path.resolve(process.argv[2] || path.join(repoRoot, "verification", "daynight-v1", "data", "bench-200.pdf"));
  console.log(JSON.stringify(makePdf200(out)));
}
