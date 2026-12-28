//! Best-effort mapping from a rendered text selection to M2 text anchors (source line/col + char offsets).
//! Markdown rendered HTML loses source offsets, so we fall back to locating the quote in the decoded source.

import type { TextAnchor } from "../../services/contractM2";

export interface QuoteAnchorResult {
  anchor: TextAnchor | null;
  quotePrefix?: string;
  quoteSuffix?: string;
}

function lineColAt(source: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < offset; i++) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
      lastBreak = i;
    }
  }
  return { line, col: offset - lastBreak };
}

function charIndex(source: string, offset: number): number {
  // Rust counts Unicode scalar values; JS slice(0, offset) counts UTF-16 code units.
  return Array.from(source.slice(0, offset)).length;
}

export function quoteAnchorInSource(source: string, quote: string, exactOffset?: number): QuoteAnchorResult {
  const q = quote.trim();
  if (!q) return { anchor: null };
  let at = -1;
  if (exactOffset !== undefined && exactOffset >= 0 && source.slice(exactOffset, exactOffset + q.length) === q) {
    at = exactOffset;
  } else {
    at = source.indexOf(q);
  }
  if (at < 0) return { anchor: null };
  const end = at + q.length;
  const startPos = lineColAt(source, at);
  const endPos = lineColAt(source, end);
  const charStart = charIndex(source, at);
  const charEnd = charIndex(source, end);
  const anchor: TextAnchor = {
    kind: "text",
    lineStart: startPos.line,
    colStart: startPos.col,
    lineEnd: endPos.line,
    colEnd: endPos.col,
    charStart,
    charEnd,
    basis: "source",
  };
  const quotePrefix = at > 0 ? source.slice(Math.max(0, at - 24), at) : undefined;
  const quoteSuffix = end < source.length ? source.slice(end, Math.min(source.length, end + 24)) : undefined;
  return {
    anchor,
    ...(quotePrefix ? { quotePrefix } : {}),
    ...(quoteSuffix ? { quoteSuffix } : {}),
  };
}

export function textLineFrac(source: string, lineStart: number): number {
  const total = Math.max(1, source.split("\n").length);
  return Math.min(1, Math.max(0, (lineStart - 1) / total));
}