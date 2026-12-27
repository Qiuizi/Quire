//! PDF 文本层的共享类型与纯几何工具（不依赖 DOM / React，可在 Node 下单测）。
//!
//! 坐标约定与 Rust 侧一致：矩形以 pt 为单位，原点在页面左上，已按 `/Rotate` 与
//! cropbox 调整；`scale` 是当前 CSS px / pt（与 `PdfView` 渲染位图同一倍率）。

/** 页面里的一个文字矩形（pt，原点左上）。 */
export interface TextRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 页面里的一个可提取文字项（与 Rust `TextItem` 对应）。 */
export interface PdfTextItem {
  text: string;
  rect: TextRect;
  fontSize?: number;
  vertical: boolean;
}

/** 一页的提取结果（与 Rust `PageText` 对应）。 */
export interface PdfPageText {
  width: number;
  height: number;
  items: PdfTextItem[];
}

/** 把 pt 矩形按渲染倍率缩成 CSS px 矩形。 */
export function scaleRect(rect: TextRect, scale: number): TextRect {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    x: rect.x * s,
    y: rect.y * s,
    w: rect.w * s,
    h: rect.h * s,
  };
}

/** 合并两个矩形的外接矩形。 */
export function combineRects(a: TextRect, b: TextRect): TextRect {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** 一串矩形的外接矩形；空数组返回 `null`。 */
export function unionRects(rects: TextRect[]): TextRect | null {
  if (rects.length === 0) return null;
  return rects.slice(1).reduce((acc, r) => combineRects(acc, r), rects[0]);
}

/** 归一化查询串：去首尾空白、小写（大小写不敏感匹配；中文不受影响）。 */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** 粗略判断一个矩形是否落在页面内（容差 1pt）。 */
export function rectInPage(rect: TextRect, page: { width: number; height: number }): boolean {
  return (
    rect.x >= -1 &&
    rect.y >= -1 &&
    rect.x + rect.w <= page.width + 1 &&
    rect.y + rect.h <= page.height + 1
  );
}
