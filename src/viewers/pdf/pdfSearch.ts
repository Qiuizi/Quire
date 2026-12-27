import type { PageTextLayer, TextSpan } from "../../services/contract";
import type { SearchHit } from "../adapter";

function snippetAround(text: string, at: number, len: number): string {
  const start = Math.max(0, at - 28);
  const end = Math.min(text.length, at + len + 28);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

/** Search a PageTextLayer. Spans yield positional quads; lopdf fallback yields snippet-only hits. */
export function searchPageLayer(layer: PageTextLayer, query: string): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const needle = q.toLowerCase();
  const hits: SearchHit[] = [];
  if (layer.spans && layer.spans.length > 0) {
    layer.spans.forEach((span: TextSpan, si: number) => {
      const hay = span.text.toLowerCase();
      if (!hay) return;
      let from = 0;
      let mi = 0;
      while (hits.length < 300) {
        const at = hay.indexOf(needle, from);
        if (at < 0) break;
        hits.push({
          id: `p${layer.page}-s${si}-m${mi}`,
          page: layer.page,
          snippet: snippetAround(span.text, at, q.length),
          quads: [span.bbox],
        });
        mi += 1;
        from = at + Math.max(1, q.length);
      }
    });
    return hits;
  }
  const plain = layer.plainText ?? "";
  const hay = plain.toLowerCase();
  let from = 0;
  let idx = 0;
  while (hits.length < 300) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    hits.push({
      id: `p${layer.page}-plain-${idx}`,
      page: layer.page,
      snippet: snippetAround(plain, at, q.length),
      quads: [],
    });
    idx += 1;
    from = at + Math.max(1, q.length);
  }
  return hits;
}

export function hitsOnPage(hits: SearchHit[], page: number): Array<{ hit: SearchHit; index: number }> {
  const out: Array<{ hit: SearchHit; index: number }> = [];
  hits.forEach((hit, index) => {
    if (hit.page === page) out.push({ hit, index });
  });
  return out;
}