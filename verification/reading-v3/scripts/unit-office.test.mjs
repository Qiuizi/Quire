// Office 导航模块单元测试：src/lib/officePosition.ts 纯逻辑 + src/lib/bookmarks.ts 锚点扩展。
// 运行：node verification/reading-v3/scripts/run-unit-office.mjs
// 覆盖：location↔anchor 往返、单元格 / 指纹归一化、越界 / 工作表缺失 / 隐藏目标 / 指纹不一致判定、
//       工作表换序按名定位、进度记录互转、旧格式书签兼容、非法 Office 锚点丢弃、同位置查找。
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCellAddress,
  normalizeFingerprint,
  colToLetters,
  cellAddressFromRowCol,
  locationFromAnchor,
  anchorFromLocation,
  validateAnchor,
  recordToAnchor,
  locationFromRecord,
  restoreTargetFromRecord,
  progressPatchFromLocation,
  sameLocation,
  describeLocation,
  initialLocation,
  isOfficeKind,
} from "../../../src/lib/officePosition.ts";
import {
  BOOKMARKS_KEY,
  normalizeBookmarks,
  addBookmark,
  removeBookmark,
  findBookmarkAt,
  bookmarksFor,
  pathKey,
} from "../../../src/lib/bookmarks.ts";
import { progressKey } from "../../../src/lib/progress.ts";

/* ---------------- 假 localStorage（bookmarks 默认实例惰性读取） ---------------- */
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const FP_A = "9f2c4a71b3";
const FP_B = "1a2b3c4d5e6f";

test("isOfficeKind 识别三种 Office 格式", () => {
  assert.equal(isOfficeKind("docx"), true);
  assert.equal(isOfficeKind("pptx"), true);
  assert.equal(isOfficeKind("xlsx"), true);
  assert.equal(isOfficeKind("pdf"), false);
  assert.equal(isOfficeKind(undefined), false);
});

test("单元格地址归一化：大小写归一、非法丢弃", () => {
  assert.equal(normalizeCellAddress("b12"), "B12");
  assert.equal(normalizeCellAddress("A1"), "A1");
  assert.equal(normalizeCellAddress("  xfd1048576  "), "XFD1048576");
  assert.equal(normalizeCellAddress("A01"), undefined);
  assert.equal(normalizeCellAddress("A"), undefined);
  assert.equal(normalizeCellAddress(""), undefined);
  assert.equal(normalizeCellAddress(12), undefined);
  assert.equal(normalizeCellAddress("AA12345678"), undefined);
});

test("指纹归一化：小写、长度 / 字符校验", () => {
  assert.equal(normalizeFingerprint("9F2C4A71B3"), "9f2c4a71b3");
  assert.equal(normalizeFingerprint("xyz"), undefined);
  assert.equal(normalizeFingerprint(undefined), undefined);
});

test("列号 / 行列号 → A1 地址", () => {
  assert.equal(colToLetters(0), "A");
  assert.equal(colToLetters(25), "Z");
  assert.equal(colToLetters(26), "AA");
  assert.equal(colToLetters(27), "AB");
  assert.equal(colToLetters(701), "ZZ");
  assert.equal(cellAddressFromRowCol(0, 0), "A1");
  assert.equal(cellAddressFromRowCol(3, 27), "AB4");
  assert.equal(cellAddressFromRowCol(-1, 0), undefined);
  assert.equal(cellAddressFromRowCol(1, NaN), undefined);
});

test("DOCX：anchor ↔ location 往返", () => {
  const anchor = { page: 3, pageFrac: 0.4, scrollFrac: 0.2, fingerprint: FP_A };
  const loc = locationFromAnchor(anchor, "docx");
  assert.deepEqual(loc, { kind: "docx", page: 3, pageFrac: 0.4, scrollFrac: 0.2 });
  const back = anchorFromLocation(loc, FP_A);
  assert.equal(back.page, 3);
  assert.equal(back.pageFrac, 0.4);
  assert.equal(back.scrollFrac, 0.2);
  assert.equal(back.fingerprint, FP_A);
});

test("PPTX：anchor ↔ location 往返", () => {
  const loc = locationFromAnchor({ slide: 5 }, "pptx");
  assert.deepEqual(loc, { kind: "pptx", slide: 5 });
  const back = anchorFromLocation(loc, FP_A);
  assert.equal(back.slide, 5);
  assert.equal(back.fingerprint, FP_A);
});

test("XLSX：anchor ↔ location 往返，单元格大写归一", () => {
  const loc = locationFromAnchor({ sheet: "报名人数", cell: "b12" }, "xlsx");
  assert.deepEqual(loc, { kind: "xlsx", sheet: "报名人数", cell: "B12" });
  const back = anchorFromLocation(loc, FP_B);
  assert.equal(back.sheet, "报名人数");
  assert.equal(back.cell, "B12");
  assert.equal(back.fingerprint, FP_B);
});

test("locationFromAnchor 拒绝缺失 / 非法字段", () => {
  assert.equal(locationFromAnchor({}, "docx"), null);
  assert.equal(locationFromAnchor({ page: -1 }, "docx"), null);
  assert.equal(locationFromAnchor({ page: 1.5 }, "docx"), null);
  assert.equal(locationFromAnchor({}, "pptx"), null);
  assert.equal(locationFromAnchor({ slide: -2 }, "pptx"), null);
  assert.equal(locationFromAnchor({}, "xlsx"), null);
  assert.equal(locationFromAnchor({ sheet: "  " }, "xlsx"), null);
  // XLSX 单元格非法时丢弃单元格，保留工作表
  const loc = locationFromAnchor({ sheet: "读书单", cell: "bad!" }, "xlsx");
  assert.deepEqual(loc, { kind: "xlsx", sheet: "读书单" });
});

test("validateAnchor：DOCX 越界判失效，范围内有效", () => {
  const ctx = { kind: "docx", pageCount: 5, fingerprint: FP_A };
  const ok = validateAnchor({ page: 2 }, ctx);
  assert.equal(ok.status, "valid");
  const bad = validateAnchor({ page: 9 }, ctx);
  assert.equal(bad.status, "invalid");
  assert.equal(bad.reason, "page-out-of-range");
  assert.ok(bad.message);
});

test("validateAnchor：PPTX 越界 / 隐藏幻灯片判失效", () => {
  const ctx = { kind: "pptx", slideCount: 3, hiddenSlides: [1], fingerprint: FP_A };
  assert.equal(validateAnchor({ slide: 0 }, ctx).status, "valid");
  const over = validateAnchor({ slide: 7 }, ctx);
  assert.equal(over.status, "invalid");
  assert.equal(over.reason, "slide-out-of-range");
  const hidden = validateAnchor({ slide: 1 }, ctx);
  assert.equal(hidden.status, "invalid");
  assert.equal(hidden.reason, "target-hidden");
});

test("validateAnchor：XLSX 按工作表名定位，换序仍有效；删除 / 改名判失效", () => {
  // 换序：原 ["报名人数","读书单"] → ["读书单","报名人数"]，按名字仍命中。
  const reordered = { kind: "xlsx", sheetNames: ["读书单", "报名人数"] };
  const still = validateAnchor({ sheet: "报名人数", cell: "C3" }, reordered);
  assert.equal(still.status, "valid");

  const missing = validateAnchor({ sheet: "已删除表" }, { kind: "xlsx", sheetNames: ["报名人数", "读书单"] });
  assert.equal(missing.status, "invalid");
  assert.equal(missing.reason, "sheet-missing");
});

test("validateAnchor：XLSX 单元格非法降级到工作表级，不判整锚点失效", () => {
  const ctx = { kind: "xlsx", sheetNames: ["报名人数"] };
  const r = validateAnchor({ sheet: "报名人数", cell: "??" }, ctx);
  assert.equal(r.status, "valid");
  assert.equal(r.reason, "cell-invalid");
  assert.deepEqual(r.location, { kind: "xlsx", sheet: "报名人数" });
});

test("validateAnchor：指纹不一致判“原文件被替换”，禁止跳到貌似正确的位置", () => {
  const ctx = { kind: "pptx", slideCount: 4, fingerprint: FP_B };
  const mismatch = validateAnchor({ slide: 1, fingerprint: FP_A }, ctx);
  assert.equal(mismatch.status, "invalid");
  assert.equal(mismatch.reason, "fingerprint-mismatch");
  assert.ok(mismatch.message);
});

test("validateAnchor：旧数据无指纹时兼容（不据此判失效）", () => {
  const ctx = { kind: "docx", pageCount: 4, fingerprint: FP_A };
  const oldNoFp = validateAnchor({ page: 1 }, ctx);
  assert.equal(oldNoFp.status, "valid");
  const anchorFpButNoCurrent = validateAnchor({ slide: 1, fingerprint: FP_A }, { kind: "pptx", slideCount: 3 });
  assert.equal(anchorFpButNoCurrent.status, "valid");
});

test("进度记录 ↔ 位置 / 锚点互转", () => {
  const docxRec = { page: 2, pageFrac: 0.3, scrollFrac: 0.5, fingerprint: FP_A, at: 1000 };
  assert.deepEqual(locationFromRecord(docxRec, "docx"), { kind: "docx", page: 2, pageFrac: 0.3, scrollFrac: 0.5 });
  const pptxRec = { slide: 1, fingerprint: FP_B };
  assert.deepEqual(locationFromRecord(pptxRec, "pptx"), { kind: "pptx", slide: 1 });
  const xlsxRec = { sheet: "读书单", cell: "c3" };
  assert.deepEqual(locationFromRecord(xlsxRec, "xlsx"), { kind: "xlsx", sheet: "读书单", cell: "C3" });
  assert.equal(locationFromRecord(null, "docx"), null);

  const anchor = recordToAnchor(xlsxRec);
  assert.equal(anchor.sheet, "读书单");
  assert.equal(anchor.cell, "C3");

  const patch = progressPatchFromLocation({ kind: "xlsx", sheet: "读书单", cell: "C3" }, FP_A);
  assert.deepEqual(patch, { sheet: "读书单", cell: "C3", fingerprint: FP_A });
  const patchDocx = progressPatchFromLocation({ kind: "docx", page: 4 }, FP_B);
  assert.equal(patchDocx.page, 4);
  assert.equal(patchDocx.fingerprint, FP_B);
});

test("restoreTargetFromRecord：指纹不一致时恢复判失效，不猜测位置", () => {
  const rec = { slide: 2, fingerprint: FP_A };
  const ctx = { kind: "pptx", slideCount: 5, fingerprint: FP_B };
  const r = restoreTargetFromRecord(rec, "pptx", ctx);
  assert.equal(r.status, "invalid");
  assert.equal(r.reason, "fingerprint-mismatch");
  const ok = restoreTargetFromRecord({ slide: 2 }, "pptx", ctx);
  assert.equal(ok.status, "valid");
  const none = restoreTargetFromRecord(null, "docx", { kind: "docx", pageCount: 3 });
  assert.equal(none.status, "invalid");
});

test("sameLocation：同位置判定", () => {
  assert.equal(sameLocation({ kind: "docx", page: 1 }, { kind: "docx", page: 1 }), true);
  assert.equal(sameLocation({ kind: "docx", page: 1 }, { kind: "docx", page: 2 }), false);
  assert.equal(sameLocation({ kind: "pptx", slide: 3 }, { kind: "pptx", slide: 3 }), true);
  assert.equal(
    sameLocation({ kind: "xlsx", sheet: "S", cell: "A1" }, { kind: "xlsx", sheet: "S", cell: "A1" }),
    true,
  );
  assert.equal(
    sameLocation({ kind: "xlsx", sheet: "S", cell: "A1" }, { kind: "xlsx", sheet: "S", cell: "B2" }),
    false,
  );
  assert.equal(sameLocation({ kind: "docx", page: 1 }, { kind: "pptx", slide: 1 }), false);
});

test("describeLocation：三类位置文案", () => {
  assert.equal(describeLocation({ kind: "docx", page: 2 }), "第 3 页");
  assert.equal(describeLocation({ kind: "pptx", slide: 0 }), "第 1 页幻灯片");
  assert.equal(describeLocation({ kind: "xlsx", sheet: "读书单" }), "读书单");
  assert.equal(describeLocation({ kind: "xlsx", sheet: "读书单", cell: "C3" }), "读书单 · C3");
});

test("路径键：同名不同目录归一化后不同；同路径大小写 / 分隔符归一", () => {
  const a = progressKey("D:/资料/club.xlsx");
  const b = progressKey("E:/备份/club.xlsx");
  assert.notEqual(a, b);
  assert.equal(progressKey("D:/资料/club.xlsx"), progressKey("D:\\资料\\club.xlsx\\"));
  assert.equal(pathKey("D:/资料/club.xlsx"), progressKey("D:/资料/club.xlsx"));
});

/* ---------------- bookmarks.ts 兼容与 Office 锚点 ---------------- */

test("旧格式书签（MD/PDF/纯文本）仍能读出，字段不丢", () => {
  mem.clear();
  const old = {
    [pathKey("D:/旧文/a.md")]: [
      { id: "bm-1", title: "小结", kind: "md", anchor: { headingId: "h-xiaojie", headingTitle: "小结", scrollFrac: 0.42 }, at: 1000 },
      { id: "bm-2", title: "第 2 页", kind: "pdf", anchor: { page: 1, pageFrac: 0.6 }, at: 1001 },
    ],
  };
  mem.set(BOOKMARKS_KEY, JSON.stringify(old));
  const list = bookmarksFor("D:/旧文/a.md");
  assert.equal(list.length, 2);
  assert.equal(list[0].anchor.headingId, "h-xiaojie");
  assert.equal(list[0].anchor.scrollFrac, 0.42);
  assert.equal(list[1].anchor.page, 1);
});

test("normalizeBookmarks：Office 锚点归一化，非法字段丢弃", () => {
  const map = normalizeBookmarks({
    [pathKey("D:/簿/club.xlsx")]: [
      { id: "x1", title: "报名", kind: "xlsx", anchor: { sheet: "报名人数", cell: "b12", fingerprint: FP_A }, at: 2000 },
      { id: "x2", title: "坏单元格", kind: "xlsx", anchor: { sheet: "读书单", cell: "!!" }, at: 2001 },
      { id: "x3", title: "坏幻灯片", kind: "pptx", anchor: { slide: -3 }, at: 2002 },
      { id: "x4", title: "空锚点", kind: "docx", anchor: {}, at: 2003 },
    ],
  });
  const list = map[pathKey("D:/簿/club.xlsx")];
  assert.equal(list.length, 2);
  assert.equal(list[0].anchor.sheet, "报名人数");
  assert.equal(list[0].anchor.cell, "B12");
  assert.equal(list[0].anchor.fingerprint, FP_A);
  assert.equal(list[1].anchor.sheet, "读书单");
  assert.equal(list[1].anchor.cell, undefined);
});

test("addBookmark / findBookmarkAt / removeBookmark：XLSX 同位置查找与删除", () => {
  mem.clear();
  const p = "D:/簿/club.xlsx";
  addBookmark(p, { title: "报名人数 · B12", kind: "xlsx", anchor: { sheet: "报名人数", cell: "b12", fingerprint: FP_A } });
  const list = bookmarksFor(p);
  assert.equal(list.length, 1);
  // 查找时大小写不同也能命中（归一化后比较）
  const hit = findBookmarkAt(p, { sheet: "报名人数", cell: "B12" });
  assert.ok(hit);
  const miss = findBookmarkAt(p, { sheet: "读书单", cell: "C3" });
  assert.equal(miss, undefined);
  removeBookmark(p, hit.id);
  assert.equal(bookmarksFor(p).length, 0);
});

test("PPTX 书签按幻灯片索引同位置查找", () => {
  mem.clear();
  const p = "D:/簿/club.pptx";
  addBookmark(p, { title: "第 3 页", kind: "pptx", anchor: { slide: 2 } });
  assert.ok(findBookmarkAt(p, { slide: 2 }));
  assert.equal(findBookmarkAt(p, { slide: 3 }), undefined);
});

test("initialLocation：新文档初始位置", () => {
  assert.deepEqual(initialLocation("docx"), { kind: "docx", page: 0 });
  assert.deepEqual(initialLocation("pptx"), { kind: "pptx", slide: 0 });
  assert.deepEqual(initialLocation("xlsx", "报名人数"), { kind: "xlsx", sheet: "报名人数", cell: "A1" });
  assert.deepEqual(initialLocation("xlsx"), { kind: "xlsx", sheet: "", cell: "A1" });
});

test("findBookmarkAt 按 kind 区分：PDF 容差比较 pageFrac；DOCX 同页即同一处", () => {
  mem.clear();
  const pdfPath = "D:/簿/a.pdf";
  addBookmark(pdfPath, { title: "PDF 第 2 页", kind: "pdf", anchor: { page: 1, pageFrac: 0.2 } });
  // PDF：pageFrac 差 0.05 在 0.12 容差内 → 命中；差 0.3 超出 → 不命中。
  assert.ok(findBookmarkAt(pdfPath, { page: 1, pageFrac: 0.25 }, "pdf"));
  assert.equal(findBookmarkAt(pdfPath, { page: 1, pageFrac: 0.55 }, "pdf"), undefined);

  const docxPath = "D:/簿/a.docx";
  addBookmark(docxPath, { title: "DOCX 第 3 页", kind: "docx", anchor: { page: 2, pageFrac: 0.9 } });
  // DOCX：同 page 即命中，不看 pageFrac。
  assert.ok(findBookmarkAt(docxPath, { page: 2, pageFrac: 0.0 }, "docx"));
  // 不传 kind 保持旧行为：pageFrac 差 0.9 超出容差 → 不命中（向后兼容）。
  assert.equal(findBookmarkAt(docxPath, { page: 2, pageFrac: 0.0 }), undefined);
  assert.equal(findBookmarkAt(docxPath, { page: 3 }, "docx"), undefined);
});
