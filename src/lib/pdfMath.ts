//! PDF 阅读器的纯计算（不依赖 DOM / React，可用 `node --experimental-strip-types --test` 直接测试）。

export interface PageDims {
  width: number;
  height: number;
}

export type FitMode = "width" | "page" | "custom";

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
/** 页面四周留白（px），和 styles.css 里 `.pdf-stack` 的内边距保持一致。 */
export const PDF_PAD_X = 28;
export const PDF_PAD_Y = 24;

export function clampScale(s: number): number {
  if (!Number.isFinite(s)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

export function roundScale(s: number): number {
  return Math.round(s * 100) / 100;
}

/**
 * 按「适应可用区域」计算缩放。
 * - width：按所有页里最宽的一页，保证横竖混排时每一页都不出横向滚动条；
 * - page：按当前页尺寸，整页可见；
 * - custom：不改缩放（返回 baseScale）。
 */
export function computeFitScale(
  mode: FitMode,
  sizes: PageDims[],
  pageIndex: number,
  viewport: { width: number; height: number },
  baseScale = 1,
): number {
  if (mode === "custom") return baseScale;
  const fallback: PageDims = { width: 612, height: 792 };
  const list = sizes.length > 0 ? sizes : [fallback];
  const availW = Math.max(80, viewport.width - PDF_PAD_X * 2);
  const availH = Math.max(80, viewport.height - PDF_PAD_Y * 2);
  if (mode === "width") {
    const maxW = Math.max(...list.map((p) => p.width || fallback.width));
    return clampScale(roundScale(availW / maxW));
  }
  const cur = list[Math.min(Math.max(pageIndex, 0), list.length - 1)] ?? fallback;
  const w = cur.width || fallback.width;
  const h = cur.height || fallback.height;
  return clampScale(roundScale(Math.min(availW / w, availH / h)));
}

export interface PageRect {
  top: number;
  bottom: number;
}

/**
 * 当前页判定（Q04）：不再用「顶部固定 96px」的阈值，而是
 * 1) 滚到最底（2px 容差）→ 最后一页（短末页也正确）；
 * 2) 滚到最顶（1px 容差）→ 第一页；
 * 3) 否则取「在视口内可见高度最大」的一页（并列时取靠前的页）。
 */
export function pickCurrentPage(
  pages: PageRect[],
  view: { top: number; bottom: number },
  scroll: { top: number; clientHeight: number; scrollHeight: number },
): number {
  if (pages.length === 0) return 0;
  if (scroll.top + scroll.clientHeight >= scroll.scrollHeight - 2) return pages.length - 1;
  if (scroll.top <= 1) return 0;
  let best = 0;
  let bestVisible = -1;
  for (let i = 0; i < pages.length; i++) {
    const r = pages[i];
    const visible = Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));
    if (visible > bestVisible + 0.5) {
      bestVisible = visible;
      best = i;
    }
  }
  return best;
}