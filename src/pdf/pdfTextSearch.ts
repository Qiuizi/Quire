//! PDF 页内 / 跨页搜索的纯逻辑：匹配、命中矩形、状态机与前后跳转索引。
//!
//! 不直接调用 IPC；调用方（Reader / PdfView）按页取到 [`PdfPageText`] 后喂给控制器。
//! 状态机区分：检索中 / 有结果 / 无结果 / 无可提取文字（扫描页）/ 已取消；
//! 新一轮搜索会让旧的异步结果过期，晚到的旧结果不会覆盖新状态。

import { assembleLines, type TextLine } from "./pdfTextLayout";
import {
  normalizeQuery,
  unionRects,
  type PdfPageText,
  type TextRect,
} from "./pdfText";

/** 搜索状态。 */
export type SearchStatus =
  | "idle" // 无查询
  | "loading" // 检索中
  | "ready" // 有命中
  | "no-results" // 有可提取文字，但无命中
  | "no-text" // 已取到的页全部无可提取文字（扫描页 / 无文本层）
  | "cancelled"; // 本轮已取消

/** 一条命中：定位到某页某行的一段正文。 */
export interface SearchHit {
  page: number;
  lineIndex: number;
  /** 命中段在行正文里的起点（字符）。 */
  start: number;
  end: number;
  rect: TextRect;
  snippet: string;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** 已取到的页面是否全部没有可提取文字。 */
  noText: boolean;
}

interface OffsetSpan {
  itemIndex: number;
  start: number;
  end: number;
  rect: TextRect;
}

/** 计算一行内各文字项在拼接正文里的字符区间。 */
function itemSpans(line: TextLine): OffsetSpan[] {
  const spans: OffsetSpan[] = [];
  let cursor = 0;
  line.items.forEach((item, itemIndex) => {
    const start = cursor;
    cursor += item.text.length;
    spans.push({ itemIndex, start, end: cursor, rect: item.rect });
  });
  return spans;
}

/** 在一行内查找查询串的全部命中。 */
export function matchLine(line: TextLine, lineIndex: number, query: string): SearchHit[] {
  const q = normalizeQuery(query);
  if (!q) return [];
  const lower = line.text.toLowerCase();
  const spans = itemSpans(line);
  const hits: SearchHit[] = [];

  let at = lower.indexOf(q);
  while (at >= 0) {
    const end = at + q.length;
    const overlapping = spans.filter((s) => s.start < end && s.end > at);
    const rect = unionRects(overlapping.map((s) => s.rect));
    if (rect) {
      const snippet = line.text.slice(Math.max(0, at - 8), Math.min(line.text.length, end + 8));
      hits.push({ page: -1, lineIndex, start: at, end, rect, snippet });
    }
    at = lower.indexOf(q, at + 1);
  }
  return hits;
}

/** 跨页搜索：`pages` 为已经取到文本的页（按页序）。 */
export function searchPages(pages: PdfPageText[], query: string): SearchOutcome {
  const q = normalizeQuery(query);
  if (!q || pages.length === 0) {
    return { hits: [], noText: pages.length > 0 && pages.every((p) => p.items.length === 0) };
  }

  const hits: SearchHit[] = [];
  let textPages = 0;
  pages.forEach((page, pageIndex) => {
    if (page.items.length === 0) return;
    textPages += 1;
    const lines = assembleLines(page.items);
    lines.forEach((line, lineIndex) => {
      for (const hit of matchLine(line, lineIndex, q)) {
        hits.push({ ...hit, page: pageIndex });
      }
    });
  });

  return { hits, noText: textPages === 0 };
}

/** 搜索结果快照（不可变数据，供 UI 订阅）。 */
export interface SearchResult {
  status: SearchStatus;
  hits: SearchHit[];
  /** 当前命中下标，-1 表示无命中。 */
  active: number;
  query: string;
  runId: number;
}

const IDLE: SearchResult = { status: "idle", hits: [], active: -1, query: "", runId: 0 };

/**
 * 搜索控制器：维护本轮 `runId`，丢弃过期结果。
 *
 * 用法（Reader 侧）：
 * 1. 用户输入 → `begin(query)` 拿到 runId，状态置 `loading`；
 * 2. 按页取文本后调用 `resolve(runId, pages)`；若中途换文档 / 清空，`reset()` 或 `cancel()`；
 * 3. Enter / Shift+Enter 调 `next()` / `prev()` 循环跳转。
 */
export class PdfSearchController {
  private result: SearchResult = IDLE;

  get current(): SearchResult {
    return this.result;
  }

  /** 开始一轮搜索，返回本轮 runId。 */
  begin(query: string): number {
    const q = normalizeQuery(query);
    const runId = this.result.runId + 1;
    this.result = q
      ? { status: "loading", hits: [], active: -1, query: q, runId }
      : { ...IDLE, runId };
    return runId;
  }

  /** 本轮是否仍是最新（异步结果回来时用它判断是否过期）。 */
  isCurrent(runId: number): boolean {
    return runId === this.result.runId;
  }

  /** 用已取到的页面结算本轮结果；过期 runId 直接丢弃。 */
  resolve(runId: number, pages: PdfPageText[]): void {
    if (!this.isCurrent(runId)) return;
    const { hits, noText } = searchPages(pages, this.result.query);
    this.result = {
      status: hits.length > 0 ? "ready" : noText ? "no-text" : "no-results",
      hits,
      active: hits.length > 0 ? 0 : -1,
      query: this.result.query,
      runId,
    };
  }

  /** 取消本轮：旧异步结果不再生效。 */
  cancel(): void {
    const runId = this.result.runId + 1;
    this.result = { status: "cancelled", hits: [], active: -1, query: this.result.query, runId };
  }

  /** 清空状态（切换文档 / 关闭查找条时调用）。 */
  reset(): void {
    this.result = { ...IDLE, runId: this.result.runId + 1 };
  }

  /** 下一处（Enter）；循环回到开头。无命中返回 null。 */
  next(): SearchHit | null {
    return this.move(1);
  }

  /** 上一处（Shift+Enter）；循环回到结尾。无命中返回 null。 */
  prev(): SearchHit | null {
    return this.move(-1);
  }

  private move(delta: number): SearchHit | null {
    const n = this.result.hits.length;
    if (n === 0) return null;
    const next = (((this.result.active + delta) % n) + n) % n;
    this.result = { ...this.result, active: next };
    return this.result.hits[next];
  }

  /** 直接跳到指定命中下标（越界返回 null）。 */
  goTo(index: number): SearchHit | null {
    const n = this.result.hits.length;
    if (index < 0 || index >= n) return null;
    this.result = { ...this.result, active: index };
    return this.result.hits[index];
  }
}
