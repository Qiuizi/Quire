//! Selection geometry helpers shared by PDF / Flow / Office adapters.
//! Converts DOM Selection client rects into per-line viewport rectangles for the M2 floating toolbar.

import type { SelectionRect } from "../adapter";

export interface SelectionGeometry {
  /** Raw client rects (DOMRect) for legacy consumers. */
  rects: DOMRect[];
  /** Per-line rects in viewport coordinates, top → bottom. */
  lineRects: SelectionRect[];
  firstLineRect: SelectionRect | null;
  lastLineRect: SelectionRect | null;
}

function toRect(r: DOMRect): SelectionRect {
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

export function readSelectionGeometry(sel: Selection | null = window.getSelection()): SelectionGeometry | null {
  if (!sel || sel.rangeCount === 0) return null;
  const rects: DOMRect[] = [];
  for (let i = 0; i < sel.rangeCount; i++) {
    for (const r of Array.from(sel.getRangeAt(i).getClientRects())) {
      if (r.width > 0.5 && r.height > 0.5) rects.push(r);
    }
  }
  if (rects.length === 0) return null;
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: SelectionRect[] = [];
  for (const r of sorted) {
    const cur = lines[lines.length - 1];
    if (cur) {
      const overlap = Math.min(cur.y + cur.h, r.bottom) - Math.max(cur.y, r.top);
      if (overlap > Math.min(cur.h, r.height) * 0.6) {
        const x = Math.min(cur.x, r.left);
        const y = Math.min(cur.y, r.top);
        const right = Math.max(cur.x + cur.w, r.right);
        const bottom = Math.max(cur.y + cur.h, r.bottom);
        lines[lines.length - 1] = { x, y, w: right - x, h: bottom - y };
        continue;
      }
    }
    lines.push(toRect(r));
  }
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  return {
    rects,
    lineRects: lines,
    firstLineRect: lines[0] ?? null,
    lastLineRect: lines[lines.length - 1] ?? null,
  };
}

/** Viewport-space bounds of an element (for echo toolbar anchored on an existing highlight). */
export function rectOfElement(el: Element): SelectionRect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}