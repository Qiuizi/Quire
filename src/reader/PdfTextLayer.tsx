//! 叠加在单页渲染画布上的透明可选中文本层（纯展示组件，不接 IPC、不依赖 Reader/PdfView）。
//!
//! 集成要点（由主 Agent 在 `PdfView` 的 `.pdf-sheet` 容器内挂载）：
//! - 容器需要 `position: relative`（`.pdf-sheet` 已是定位容器）；
//! - 传入本页 `items`（Rust 提取结果，pt 坐标）与当前 `scale`（CSS px / pt）；
//! - `highlights` / `activeRect` 为搜索命中矩形（pt），由 Reader 按当前页挑选传入；
//! - 层内 span 直接放正文文本，选中 / 复制得到原文；缩放 / 跳页后 props 重算，坐标随之更新。

import type { PdfTextItem, TextRect } from "../platform";
import { scaleRect } from "../pdf/pdfText";

export interface PdfTextLayerProps {
  /** 本页文字项；未取到时传空数组。 */
  items?: PdfTextItem[];
  /** 当前渲染倍率（CSS px / pt），与渲染位图同一倍率。 */
  scale: number;
  /** 本页需要高亮的命中矩形（pt）。 */
  highlights?: TextRect[];
  /** 当前激活的命中矩形（pt）；无激活项传 `null` / 省略。 */
  activeRect?: TextRect | null;
  /** 页面索引（0 基），写进 span 的 data 属性供选区复制还原内容流顺序。 */
  pageIndex?: number;
}

/** 两个矩形是否相交（容差 0.5pt，避免边界误差漏掉命中）。 */
function intersects(a: TextRect, b: TextRect): boolean {
  const tol = 0.5;
  return (
    a.x + a.w + tol > b.x &&
    b.x + b.w + tol > a.x &&
    a.y + a.h + tol > b.y &&
    b.y + b.h + tol > a.y
  );
}

/**
 * 透明文本层：绝对定位的 span 按文字项矩形摆放。
 * 本身不画背景、不拦截页面滚动；文字可被选中复制。
 */
export default function PdfTextLayer({
  items = [],
  scale,
  highlights = [],
  activeRect = null,
  pageIndex = 0,
}: PdfTextLayerProps) {
  if (items.length === 0) return null;

  return (
    <div className="pdf-text-layer" aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}>
      {items.map((item, index) => {
        const r = scaleRect(item.rect, scale);
        const hit = highlights.some((h) => intersects(h, item.rect));
        const active = activeRect != null && intersects(activeRect, item.rect);
        const fontSize = item.fontSize != null ? item.fontSize * scale : Math.max(1, r.h * 1.12);
        return (
          <span
            key={index}
            data-pdf-item={index}
            data-pdf-page={pageIndex}
            className={active ? "pdf-text-item pdf-text-hit pdf-text-hit-active" : hit ? "pdf-text-item pdf-text-hit" : "pdf-text-item"}
            style={{
              position: "absolute",
              left: r.x,
              top: r.y,
              width: r.w,
              height: r.h,
              fontSize,
              lineHeight: `${Math.max(1, r.h)}px`,
              whiteSpace: "pre",
              overflow: "visible",
              pointerEvents: "auto",
              userSelect: "text",
              WebkitUserSelect: "text",
              color: "transparent",
              margin: 0,
              padding: 0,
            }}
          >
            {item.text}
          </span>
        );
      })}
    </div>
  );
}
