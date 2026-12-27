// PDF 文本层纯逻辑单测（坐标映射 / 行段组装 / 搜索状态机 / 前后跳转 / 过期丢弃）。
// 运行：node verification/reading-v3/scripts/run-unit-pdftext.mjs
import test from "node:test";
import assert from "node:assert/strict";

import {
  scaleRect,
  combineRects,
  unionRects,
  normalizeQuery,
} from "../../../src/pdf/pdfText.ts";
import { assembleLines, assembleBlocks } from "../../../src/pdf/pdfTextLayout.ts";
import {
  searchPages,
  matchLine,
  PdfSearchController,
} from "../../../src/pdf/pdfTextSearch.ts";

const rect = (x, y, w, h) => ({ x, y, w, h });
const item = (text, x, y, w, h, fontSize) => ({
  text,
  rect: rect(x, y, w, h),
  fontSize,
  vertical: false,
});
const page = (items) => ({ width: 300, height: 200, items });

test("scaleRect 按倍率换算 pt 到 CSS px", () => {
  const r = scaleRect(rect(10, 20, 30, 12), 1.5);
  assert.deepEqual(r, rect(15, 30, 45, 18));
  // 非法倍率回退到 1。
  assert.deepEqual(scaleRect(rect(1, 2, 3, 4), NaN), rect(1, 2, 3, 4));
});

test("combineRects / unionRects 取外接矩形", () => {
  assert.deepEqual(combineRects(rect(0, 0, 10, 10), rect(20, 20, 5, 5)), rect(0, 0, 25, 25));
  assert.deepEqual(unionRects([rect(0, 0, 10, 10), rect(5, 5, 20, 20)]), rect(0, 0, 25, 25));
  assert.equal(unionRects([]), null);
});

test("normalizeQuery 去空白并小写（中文不受影响）", () => {
  assert.equal(normalizeQuery("  Hello World "), "hello world");
  assert.equal(normalizeQuery("中文 查询"), "中文 查询");
});

test("assembleLines 按基线聚行、行内按 x 排序", () => {
  const items = [
    item("World", 120, 40, 60, 16, 16),
    item("Hello", 20, 41, 60, 16, 16),
    item("Second", 20, 120, 70, 16, 16),
  ];
  const lines = assembleLines(items);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, "HelloWorld");
  assert.equal(lines[1].text, "Second");
  // 行矩形覆盖该行全部项。
  assert.ok(lines[0].rect.w >= 160);
});

test("assembleBlocks 按行距分段", () => {
  const lines = assembleLines([
    item("A", 20, 20, 40, 16, 16),
    item("B", 20, 40, 40, 16, 16),
    item("C", 20, 120, 40, 16, 16),
  ]);
  const blocks = assembleBlocks(lines, 12);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].text, "A\nB");
  assert.equal(blocks[1].text, "C");
});

test("matchLine 大小写不敏感并支持中文", () => {
  const line = {
    items: [item("Hello", 0, 0, 40, 16, 16), item(" 世界", 40, 0, 60, 16, 16)],
    text: "Hello 世界",
    rect: rect(0, 0, 100, 16),
  };
  const hits = matchLine(line, 0, "hello");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].start, 0);
  assert.equal(hits[0].end, 5);

  const zh = matchLine(line, 0, "世界");
  assert.equal(zh.length, 1);
  assert.equal(zh[0].snippet, "Hello 世界");
});

test("searchPages 跨页汇总命中，扫描页不计入有文字页", () => {
  const pages = [
    page([item("Quire Reader", 20, 40, 120, 16, 16)]),
    page([]), // 扫描 / 无文本层
    page([item("another line", 20, 40, 100, 16, 16)]),
  ];
  const { hits, noText } = searchPages(pages, "quire");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].page, 0);
  assert.equal(noText, false);

  const empty = searchPages([page([]), page([])], "x");
  assert.equal(empty.hits.length, 0);
  assert.equal(empty.noText, true);

  const noMatch = searchPages(pages, "不存在的词");
  assert.equal(noMatch.hits.length, 0);
  assert.equal(noMatch.noText, false);
});

test("控制器：begin→loading，resolve 后 ready，next/prev 循环", () => {
  const c = new PdfSearchController();
  const runId = c.begin("line");
  assert.equal(c.current.status, "loading");

  const pages = [
    page([item("line one", 20, 20, 60, 16, 16), item("line two", 20, 60, 60, 16, 16)]),
  ];
  c.resolve(runId, pages);
  assert.equal(c.current.status, "ready");
  assert.equal(c.current.hits.length, 2);
  assert.equal(c.current.active, 0);

  assert.equal(c.next()?.lineIndex, 1);
  assert.equal(c.next()?.lineIndex, 0, "循环回到开头");
  assert.equal(c.prev()?.lineIndex, 1);
  assert.equal(c.prev()?.lineIndex, 0);
});

test("控制器：取消 / 过期 runId 的结果被丢弃", () => {
  const c = new PdfSearchController();
  const oldRun = c.begin("old");
  // 新一轮搜索开始，旧 run 过期。
  const newRun = c.begin("new");
  c.resolve(oldRun, [page([item("old line", 20, 20, 60, 16, 16)])]);
  assert.equal(c.current.runId, newRun);
  assert.equal(c.current.status, "loading", "过期结果不得覆盖新状态");

  c.resolve(newRun, [page([item("new line", 20, 20, 60, 16, 16)])]);
  assert.equal(c.current.status, "ready");

  // cancel 后旧结果不再生效。
  c.begin("cancel-me");
  const cancelRun = c.current.runId;
  c.cancel();
  c.resolve(cancelRun, [page([item("x", 20, 20, 20, 16, 16)])]);
  assert.equal(c.current.status, "cancelled");
});

test("控制器：reset 清空状态", () => {
  const c = new PdfSearchController();
  c.begin("abc");
  c.resolve(c.current.runId, [page([item("abc", 20, 20, 20, 16, 16)])]);
  assert.equal(c.current.status, "ready");
  c.reset();
  assert.equal(c.current.status, "idle");
  assert.equal(c.current.hits.length, 0);
});

test("空查询不出命中", () => {
  const c = new PdfSearchController();
  c.begin("   ");
  assert.equal(c.current.status, "idle");
  const { hits } = searchPages([page([item("abc", 20, 20, 20, 16, 16)])], "");
  assert.equal(hits.length, 0);
});
