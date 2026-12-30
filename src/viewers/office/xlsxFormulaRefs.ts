/** Pure helpers for Excel formula reference editing (highlight, insert, arrow-key move). */

export type ArrowKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
export interface CellPos { row: number; col: number }
export interface CellRange { r1: number; c1: number; r2: number; c2: number }
export interface FormulaRefSpan {
  start: number;
  end: number;
  text: string;
  range: CellRange;
  /** number of characters in the first endpoint token (e.g. "$A$1") */
  firstLen: number;
}

export const FORMULA_REF_COLORS = [
  "#2563EB", "#16A34A", "#DC2626", "#9333EA", "#EA580C", "#0891B2",
];

const MAX_ROW = 1_048_576;
const MAX_COL = 16_384;

export function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function colLetters(col: number): string {
  let n = Math.max(1, Math.floor(col));
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function normalizeRange(a: CellPos, b: CellPos): CellRange {
  return {
    r1: Math.min(a.row, b.row),
    c1: Math.min(a.col, b.col),
    r2: Math.max(a.row, b.row),
    c2: Math.max(a.col, b.col),
  };
}

export function rangeLabel(r: CellRange): string {
  const a = `${colLetters(r.c1)}${r.r1}`;
  const b = `${colLetters(r.c2)}${r.r2}`;
  return a === b ? a : `${a}:${b}`;
}

interface RefPart { col: number; row: number; absCol: boolean; absRow: boolean }

const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)/;

function parseRefPart(s: string, pos: number): { part: RefPart; len: number } | null {
  const m = REF_RE.exec(s.slice(pos));
  if (!m) return null;
  const col = colNumber(m[2]);
  const row = parseInt(m[4], 10);
  if (!Number.isFinite(row) || row < 1 || row > MAX_ROW || col < 1 || col > MAX_COL) return null;
  return { part: { col, row, absCol: m[1] === "$", absRow: m[3] === "$" }, len: m[0].length };
}

function formatPart(p: RefPart): string {
  return `${p.absCol ? "$" : ""}${colLetters(p.col)}${p.absRow ? "$" : ""}${p.row}`;
}

/** Extract cell/range reference spans from a formula body (without the leading "="). */
export function parseFormulaRefs(body: string): FormulaRefSpan[] {
  const out: FormulaRefSpan[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === "\"") {
      i += 1;
      while (i < body.length) {
        if (body[i] === "\"") {
          if (body[i + 1] === "\"") { i += 2; continue; }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    const prev = i > 0 ? body[i - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(prev) && prev !== "") { i += 1; continue; }
    const first = parseRefPart(body, i);
    if (!first) { i += 1; continue; }
    const after = body[i + first.len] ?? "";
    if (after === "(" || after === "." || /[A-Za-z0-9_$]/.test(after)) { i += 1; continue; }
    let end = i + first.len;
    let second: { part: RefPart; len: number } | null = null;
    if (body[end] === ":") {
      second = parseRefPart(body, end + 1);
      if (second) {
        const after2 = body[end + 1 + second.len] ?? "";
        if (after2 === "(" || after2 === ".") second = null;
        else end = end + 1 + second.len;
      }
    }
    const range = normalizeRange(first.part, second ? second.part : first.part);
    out.push({ start: i, end, text: body.slice(i, end), range, firstLen: first.len });
    i = end;
  }
  return out;
}

/** Find the reference token the caret is in or immediately after. */
export function refAtCaret(body: string, caret: number): FormulaRefSpan | null {
  const spans = parseFormulaRefs(body);
  let best: FormulaRefSpan | null = null;
  for (const span of spans) {
    if (caret >= span.start && caret <= span.end) {
      if (!best || span.start >= best.start) best = span;
    }
  }
  return best;
}

/** Replace the reference around/at the caret with a new plain range label; otherwise insert at caret. */
export function insertRefAtCaret(body: string, caret: number, range: CellRange): { body: string; caret: number } {
  const label = rangeLabel(range);
  const raw = body;
  const safeCaret = Math.max(0, Math.min(caret, raw.length));
  const span = refAtCaret(raw, safeCaret);
  if (span) {
    return { body: raw.slice(0, span.start) + label + raw.slice(span.end), caret: span.start + label.length };
  }
  const insertAt = safeCaret;
  return { body: raw.slice(0, insertAt) + label + raw.slice(insertAt), caret: insertAt + label.length };
}

/** Move the reference token at the caret by an arrow key, keeping `$` absolutes and range dimensions. */
export function moveRefAtCaret(body: string, caret: number, key: ArrowKey): { body: string; caret: number; moved: boolean } {
  const span = refAtCaret(body, caret);
  if (!span) return { body, caret, moved: false };
  const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
  const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
  const first = parseRefPart(span.text, 0);
  if (!first) return { body, caret, moved: false };
  const isRange = span.firstLen < span.text.length && span.text[span.firstLen] === ":";
  const second = isRange ? parseRefPart(span.text, span.firstLen + 1) : null;
  const shiftPart = (p: RefPart): RefPart => ({
    ...p,
    col: Math.max(1, Math.min(MAX_COL, p.col + dx)),
    row: Math.max(1, Math.min(MAX_ROW, p.row + dy)),
  });
  const nextFirst = shiftPart(first.part);
  const nextSecond = second ? shiftPart(second.part) : null;
  const newText = `${formatPart(nextFirst)}${nextSecond ? `:${formatPart(nextSecond)}` : ""}`;
  if (newText === span.text) return { body, caret, moved: true };
  const relative = caret - span.start;
  const nextCaret = span.start + Math.min(relative, newText.length);
  return {
    body: body.slice(0, span.start) + newText + body.slice(span.end),
    caret: nextCaret,
    moved: true,
  };
}

/** Draft-level helpers: `draft` includes the leading "=" while ref-index helpers operate on the body. */
export function insertReferenceInFormulaDraft(draft: string, caret: number, range: CellRange): { draft: string; caret: number } {
  if (!draft.startsWith("=")) {
    const safe = Math.max(0, Math.min(caret, draft.length));
    const label = rangeLabel(range);
    return { draft: draft.slice(0, safe) + label + draft.slice(safe), caret: safe + label.length };
  }
  const body = draft.slice(1);
  const at = Math.max(0, Math.min(caret - 1, body.length));
  const res = insertRefAtCaret(body, at, range);
  return { draft: `=${res.body}`, caret: res.caret + 1 };
}

export function moveReferenceInFormulaDraft(draft: string, caret: number, key: ArrowKey): { draft: string; caret: number; moved: boolean } {
  if (!draft.startsWith("=")) return { draft, caret, moved: false };
  const body = draft.slice(1);
  const at = Math.max(0, Math.min(caret - 1, body.length));
  const res = moveRefAtCaret(body, at, key);
  if (!res.moved) return { draft, caret, moved: false };
  return { draft: `=${res.body}`, caret: res.caret + 1, moved: true };
}
