// PDF 选字 / 复制：把透明的逐字文本层选区还原成内容流顺序的正文，
// 并按几何位置补回词间空格与换行（双栏按内容流顺序，不按全局 y 排序打乱栏）。
import type { TextRect } from "./pdfText";

export interface SelectionSpan {
  page: number;
  index: number;
  text: string;
  rect: TextRect;
  /** 该文字项的字号（CSS px，与 rect 同一坐标尺度）；缺省时退回矩形高度。 */
  fontSize?: number;
}

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

function isCjk(ch: string | undefined): boolean {
  return !!ch && CJK_RE.test(ch);
}

function isBlank(text: string): boolean {
  return text.trim().length === 0;
}

/**
 * 把选中的文字项组装成可读文本（页间/换行用 \n，词间缺空格时补一个空格）。
 *
 * Rust 侧逐字形给出墨色包围盒：同一行里不同字形（如“一”和“第”、带下伸部的
 * g/y）的包围盒中心能差出半行，所以行判定按字号容差而不是矩形高度；空白字形
 * 的位置是基线小点，不参与行几何，只记一个待补空格。选区仍严格按内容流顺序
 * （index）拼接，双栏不会被全局 y 排序打乱。
 */
export function buildSelectionText(spans: SelectionSpan[]): string {
  if (spans.length === 0) return "";
  const ordered = [...spans].sort((a, b) => a.page - b.page || a.index - b.index);
  let out = "";
  let curPage: number | null = null;
  let lineCy = 0;
  let lineSize = 0;
  let lineRight = 0;
  let lastChar = "";
  let pendingSpace = false;

  const resetLine = (s: SelectionSpan, size: number, cy: number) => {
    lineCy = cy;
    lineSize = size;
    lineRight = s.rect.x + s.rect.w;
    lastChar = s.text[s.text.length - 1] ?? "";
    pendingSpace = false;
  };

  for (const s of ordered) {
    if (!s.text) continue;
    // 空白字形（空格/制表）：不更新行几何，等下一个可见字形决定补空格还是丢弃。
    if (isBlank(s.text)) {
      if (curPage !== null) pendingSpace = true;
      continue;
    }
    const cx = s.rect.x + s.rect.w / 2;
    const cy = s.rect.y + s.rect.h / 2;
    const size = s.fontSize && s.fontSize > 0 ? s.fontSize : Math.max(4, s.rect.h);

    if (curPage === null) {
      out += s.text;
      curPage = s.page;
      resetLine(s, size, cy);
      continue;
    }
    if (s.page !== curPage) {
      out = out.replace(/[ \t]+$/gm, "") + "\n" + s.text;
      curPage = s.page;
      resetLine(s, size, cy);
      continue;
    }

    const tol = Math.max(3, Math.max(size, lineSize) * 0.6);
    const gap = s.rect.x - lineRight;
    let sameLine = Math.abs(cy - lineCy) <= tol;
    // 同一基线上横跨很远的另一栏、或 x 回退到行首左侧，都视为换行/换栏。
    if (sameLine && gap > Math.max(size * 3, lineSize * 3, 24)) sameLine = false;
    if (sameLine && s.rect.x + s.rect.w < lineRight - Math.max(size * 2, 16)) sameLine = false;

    if (!sameLine) {
      out = out.replace(/[ \t]+$/gm, "") + "\n" + s.text;
      resetLine(s, size, cy);
      continue;
    }

    const firstChar = s.text[0] ?? "";
    const alreadySpaced = out.length === 0 || /\s$/.test(out);
    if (pendingSpace) {
      if (!alreadySpaced && lastChar !== " " && firstChar !== " ") out += " ";
      pendingSpace = false;
    } else if (
      gap > Math.max(size, lineSize) * 0.28 &&
      lastChar !== " " &&
      lastChar !== "\n" &&
      firstChar !== " " &&
      (!isCjk(lastChar) && !isCjk(firstChar) || gap > Math.max(size, lineSize) * 0.5)
    ) {
      out += " ";
    }
    out += s.text;
    // 逐字形中心做滑动平均，减小个别下伸/上伸字形对行中心的影响。
    lineCy = lineCy * 0.8 + cy * 0.2;
    lineSize = Math.max(lineSize, size);
    lineRight = Math.max(lineRight, s.rect.x + s.rect.w);
    lastChar = s.text[s.text.length - 1] ?? "";
  }
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function partialTextForSpan(span: HTMLElement, range: Range): string {
  const a = document.createRange();
  a.selectNodeContents(span);
  const startCmp = range.compareBoundaryPoints(Range.START_TO_START, a);
  if (startCmp > 0) {
    if (!span.contains(range.startContainer)) return "";
    a.setStart(range.startContainer, range.startOffset);
  }
  const endCmp = range.compareBoundaryPoints(Range.END_TO_END, a);
  if (endCmp < 0) {
    if (!span.contains(range.endContainer)) return "";
    a.setEnd(range.endContainer, range.endOffset);
  }
  return a.toString();
}

/** 从 PDF 阅读容器里读取当前原生选区，按内容流顺序返回正文；没有有效选区返回空串。 */
export function extractPdfSelectionText(container: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  const range = sel.getRangeAt(0);
  const spans = Array.from(container.querySelectorAll<HTMLElement>(".pdf-text-layer [data-pdf-item]"));
  const picked: SelectionSpan[] = [];
  for (const span of spans) {
    if (!range.intersectsNode(span)) continue;
    const text = partialTextForSpan(span, range);
    if (!text) continue;
    const item = Number.parseInt(span.dataset.pdfItem || "", 10);
    const page = Number.parseInt(span.dataset.pdfPage || "", 10);
    if (!Number.isFinite(item) || !Number.isFinite(page)) continue;
    const fontSize = parseFloat(span.style.fontSize);
    picked.push({
      page,
      index: item,
      text,
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? fontSize : undefined,
      rect: {
        x: parseFloat(span.style.left) || 0,
        y: parseFloat(span.style.top) || 0,
        w: parseFloat(span.style.width) || 0,
        h: parseFloat(span.style.height) || 0,
      },
    });
  }
  return buildSelectionText(picked);
}