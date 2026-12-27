// PDF 按页文字提取的会话内缓存。只在某页进入视口附近或查找需要时请求；
// 不在打开文档时预提取全文。缓存键包含 docId 与页索引，切换快照不会串用旧结果。
import { api, type DocHandle, type PdfPageText, type PdfTextItem } from "../platform";

const cache = new Map<string, Promise<PdfPageText | null>>();

function keyOf(docId: number, page: number): string {
  return `${docId}:${page}`;
}

/** 清理同一字形被重复绘制（FillStroke 等）产生的近似重复项，保持内容流顺序。 */
export function normalizePageText(raw: PdfPageText | null): PdfPageText | null {
  if (!raw) return null;
  const kept: PdfTextItem[] = [];
  for (const it of raw.items || []) {
    if (!it || typeof it.text !== "string" || !it.text || !it.rect) continue;
    const r = it.rect;
    if (![r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)) || r.w <= 0 || r.h <= 0) continue;
    const dup = kept.some(
      (k) =>
        k.text === it.text &&
        Math.abs(k.rect.x - r.x) < 0.6 &&
        Math.abs(k.rect.y - r.y) < 0.6 &&
        Math.abs(k.rect.w - r.w) < 0.6 &&
        Math.abs(k.rect.h - r.h) < 0.6,
    );
    if (!dup) kept.push(it);
  }
  return { width: raw.width, height: raw.height, items: kept };
}

/** 取某页文本（带缓存）。失败不缓存，下次可重试。 */
export function loadPdfPageText(doc: DocHandle, page: number): Promise<PdfPageText | null> {
  const key = keyOf(doc.docId, page);
  const hit = cache.get(key);
  if (hit) return hit;
  const p = api
    .pdfPageText(doc, page)
    .then((t) => normalizePageText(t))
    .catch((e) => {
      cache.delete(key);
      throw e;
    });
  cache.set(key, p);
  return p;
}

/** 关闭/切换文档后丢弃该文档的缓存（内存有界；旧请求晚到也不会被新文档命中）。 */
export function clearPdfTextCache(docId?: number): void {
  if (docId == null) {
    cache.clear();
    return;
  }
  const prefix = `${docId}:`;
  for (const k of Array.from(cache.keys())) {
    if (k.startsWith(prefix)) cache.delete(k);
  }
}