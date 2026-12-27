import type { PageSize } from "../../services/contract";

export const PT_TO_CSS = 96 / 72;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Request scale = zoom × devicePixelRatio × (96/72), quantized to 0.01. */
export function requestScale(zoom: number, dpr: number): number {
  return Math.max(0.01, round2(zoom * dpr * PT_TO_CSS));
}

/** Thumbnail request scale = cssWidth × dpr / pageWidthPt. */
export function thumbScale(cssWidth: number, dpr: number, widthPt: number): number {
  return Math.max(0.01, round2((cssWidth * dpr) / Math.max(1, widthPt)));
}

export function rotatedDims(page: PageSize, rotation: 0 | 90 | 180 | 270): { wPt: number; hPt: number } {
  return rotation === 90 || rotation === 270
    ? { wPt: page.heightPt, hPt: page.widthPt }
    : { wPt: page.widthPt, hPt: page.heightPt };
}

/** CSS display size (zoom 1 = 96dpi CSS pixels) for a page with user rotation applied. */
export function pageCssSize(
  page: PageSize,
  zoom: number,
  rotation: 0 | 90 | 180 | 270,
): { width: number; height: number } {
  const { wPt, hPt } = rotatedDims(page, rotation);
  return { width: wPt * PT_TO_CSS * zoom, height: hPt * PT_TO_CSS * zoom };
}

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page) || pageCount <= 0) return 0;
  return Math.min(Math.max(0, Math.round(page)), pageCount - 1);
}

/** DOM window: visible page ± radius (2 in continuous scroll). */
export function windowAround(page: number, pageCount: number, radius = 2): { start: number; end: number } {
  const p = clampPage(page, pageCount);
  return {
    start: Math.max(0, p - radius),
    end: Math.min(Math.max(0, pageCount - 1), p + radius),
  };
}

/** Find current page index from top offsets/heights and scroll position (viewport center weighted). */
export function currentPageFromScroll(offsets: number[], heights: number[], scrollTop: number, viewportH: number): number {
  if (offsets.length === 0) return 0;
  const viewTop = scrollTop;
  const viewBottom = scrollTop + viewportH;
  let best = 0;
  let bestVisible = -1;
  for (let i = 0; i < offsets.length; i++) {
    const top = offsets[i];
    const bottom = top + heights[i];
    const visible = Math.max(0, Math.min(bottom, viewBottom) - Math.max(top, viewTop));
    if (visible > bestVisible + 0.5) {
      bestVisible = visible;
      best = i;
    }
  }
  return best;
}

export function defaultPageSize(): PageSize {
  return { widthPt: 612, heightPt: 792, rotation: 0 };
}