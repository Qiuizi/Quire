//! 文字项 → 行 / 段的组装（纯逻辑，不依赖 DOM / React）。
//!
//! Rust 侧给出的是按内容流顺序、带几何位置的文字项；这里按基线 y 聚成行、再按
//! 行距聚成段，供文本层摆放与搜索切片使用。

import { unionRects, type PdfTextItem, type TextRect } from "./pdfText";

/** 一行文字：同基线的文字项、拼接后的正文与整行外接矩形（pt）。 */
export interface TextLine {
  items: PdfTextItem[];
  text: string;
  rect: TextRect;
}

/** 一段文字：连续的若干行。 */
export interface TextBlock {
  lines: TextLine[];
  text: string;
  rect: TextRect;
}

/** 基线中心 y 容差（pt）。 */
function lineTolerance(item: PdfTextItem, fallback: number): number {
  const size = item.fontSize ?? fallback;
  return Math.max(2, size * 0.35);
}

/**
 * 把一页的文字项聚成多行。
 *
 * 先按基线中心排序；同基线（y 容差内）的项归到同一行，行内再按 x 排序。
 * 双栏 PDF 若两栏基线 y 接近，仍以内容流顺序 + x 为准，不做跨栏合并。
 */
export function assembleLines(items: PdfTextItem[], tolerancePt = 3): TextLine[] {
  const sorted = [...items].sort((a, b) => {
    const ay = a.rect.y + a.rect.h / 2;
    const by = b.rect.y + b.rect.h / 2;
    return ay - by || a.rect.x - b.rect.x;
  });

  const lines: TextLine[] = [];
  for (const item of sorted) {
    const cy = item.rect.y + item.rect.h / 2;
    const tol = Math.max(tolerancePt, lineTolerance(item, tolerancePt));
    const line = lines.find((l) => {
      const ly = l.rect.y + l.rect.h / 2;
      return Math.abs(ly - cy) <= tol;
    });
    if (line) {
      line.items.push(item);
      line.items.sort((a, b) => a.rect.x - b.rect.x);
      line.text = line.items.map((i) => i.text).join("");
      const rect = unionRects(line.items.map((i) => i.rect));
      if (rect) line.rect = rect;
    } else {
      lines.push({ items: [item], text: item.text, rect: { ...item.rect } });
    }
  }
  return lines;
}

/** 把连续的行聚成段；`gapPt` 为判定分段的最小行距（pt）。 */
export function assembleBlocks(lines: TextLine[], gapPt = 12): TextBlock[] {
  const blocks: TextBlock[] = [];
  let current: TextLine[] = [];
  let lastBottom: number | null = null;

  const flush = () => {
    if (current.length === 0) return;
    const rect = unionRects(current.map((l) => l.rect));
    blocks.push({
      lines: current,
      text: current.map((l) => l.text).join("\n"),
      rect: rect ?? { x: 0, y: 0, w: 0, h: 0 },
    });
    current = [];
  };

  for (const line of lines) {
    const top = line.rect.y;
    if (lastBottom != null && top - lastBottom > gapPt) flush();
    current.push(line);
    lastBottom = Math.max(lastBottom ?? 0, line.rect.y + line.rect.h);
  }
  flush();
  return blocks;
}
