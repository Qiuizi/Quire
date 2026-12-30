//! Geometry & DOM helpers for the M2 liquid-glass selection floating toolbar.

import type { SelectionRect } from "../../viewers/adapter";
import type { HighlightColor } from "../../viewers/adapter";

export const HIGHLIGHT_PALETTE: Array<{ id: HighlightColor; label: string }> = [
  { id: "amber", label: "暖琥珀" },
  { id: "mist", label: "雾青蓝" },
  { id: "sage", label: "鼠尾草绿" },
  { id: "lotus", label: "淡藕粉" },
];

export const OVERLAY_EXCLUDE_SELECTOR =
  ".wb-sel-toolbar, .wb-note-card, .wb-command-palette, .wb-findbar, .wb-find-ticks, .wb-toasts, .wb-dialog-overlay, .wb-right, .wb-left, .wb-row1, .wb-row2, .wb-settings-overlay";

export interface FloatingPosition {
  left: number;
  top: number;
  placement: "above" | "below";
  clampedX: boolean;
}

export function getCanvasRect(tabId?: string | null): DOMRect | null {
  const host = tabId ? document.querySelector<HTMLElement>(`.canvas-host[data-tab-id="${CSS.escape(tabId)}"]`) : null;
  const el = host || document.querySelector<HTMLElement>(".wb-canvas");
  return el ? el.getBoundingClientRect() : null;
}

/** Anchor rect: first line top .. last line bottom. */
export function anchorSpan(first: SelectionRect, last: SelectionRect): { x: number; y: number; w: number; h: number } {
  const x = Math.min(first.x, last.x);
  const right = Math.max(first.x + first.w, last.x + last.w);
  const y = Math.min(first.y, last.y);
  const bottom = Math.max(first.y + first.h, last.y + last.h);
  return { x, y, w: right - x, h: bottom - y };
}

export function computeFloatPosition(
  anchor: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
  canvas: DOMRect | null,
  gap = 8,
): FloatingPosition {
  const cLeft = canvas ? canvas.left : 0;
  const cTop = canvas ? canvas.top : 0;
  const cRight = canvas ? canvas.right : window.innerWidth;
  const cBottom = canvas ? canvas.bottom : window.innerHeight;
  const preferAbove = anchor.y - gap - height >= cTop + gap;
  const placement: "above" | "below" = preferAbove ? "above" : "below";
  const rawTop = preferAbove ? anchor.y - gap - height : anchor.y + anchor.h + gap;
  const top = Math.min(Math.max(rawTop, cTop + gap), Math.max(cTop + gap, cBottom - gap - height));
  const center = anchor.x + anchor.w / 2;
  const minLeft = cLeft + gap;
  const maxLeft = Math.max(minLeft, cRight - gap - width);
  const rawLeft = center - width / 2;
  const left = Math.min(Math.max(rawLeft, minLeft), maxLeft);
  return { left, top, placement, clampedX: left !== rawLeft };
}

/** Hit-test painted annotation marks (mark.flow-ann / .pdf-ann-mark) inside the visible canvas. */
export function findAnnotationAtPoint(x: number, y: number): string | null {
  const hosts = document.querySelectorAll<HTMLElement>(".canvas-host:not([hidden])");
  let bestId: string | null = null;
  let bestArea = Infinity;
  hosts.forEach((host) => {
    host.querySelectorAll<HTMLElement>("[data-ann-id]").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      if (x < r.left - 1 || x > r.right + 1 || y < r.top - 1 || y > r.bottom + 1) return;
      const area = r.width * r.height;
      if (area < bestArea) {
        bestArea = area;
        bestId = el.dataset.annId ?? null;
      }
    });
  });
  return bestId;
}

export function isSelectionInVisibleCanvas(sel: Selection, tabId?: string | null): boolean {
  const node = sel.anchorNode;
  const el = node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
  if (!el) return false;
  if (el.closest(OVERLAY_EXCLUDE_SELECTOR)) return false;
  const host = el.closest<HTMLElement>(".canvas-host");
  if (!host || host.hasAttribute("hidden")) return false;
  if (tabId && host.dataset.tabId !== tabId) return false;
  return true;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to execCommand */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
