// 单元测试：纯逻辑库（recent / favorites / bookmarks / prefs / homeModel / store / thumbnails）
// 运行：node --test verification/daynight-v1/scripts/unit-libs.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

// ---- localStorage 垫片（在导入 store 之前挂好；每个用例前清空） ----
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};
function resetStorage() {
  mem.clear();
  for (const k of Object.keys(import.meta)) void k;
}

// 本文件用 esbuild 打包后运行（源 TS 内部是无扩展名相对导入，Node 原生剥离类型时不解析）：
//   .\node_modules\.bin\esbuild.cmd verification\daynight-v1\scripts\unit-libs.test.mjs --bundle --platform=node --format=esm --outfile=verification\daynight-v1\data\unit-libs.bundle.mjs
//   node --test verification\daynight-v1\data\unit-libs.bundle.mjs
import * as recent from "../../../src/lib/recent.ts";
import * as favorites from "../../../src/lib/favorites.ts";
import * as bookmarks from "../../../src/lib/bookmarks.ts";
import * as prefs from "../../../src/lib/prefs.ts";
import * as homeModel from "../../../src/lib/homeModel.ts";
import * as thumbnails from "../../../src/lib/thumbnails.ts";
import * as storeMod from "../../../src/lib/store.ts";

const P = "D:\\课程资料\\操作系统\\";
function entry(i, extra = {}) {
  return {
    path: `D:\\课程资料\\操作系统\\doc-${i}.md`,
    name: `doc-${i}.md`,
    kind: "md",
    size: 100 + i,
    dir: "D:\\课程资料\\操作系统",
    at: 1000 + i,
    position: null,
    ...extra,
  };
}

test("recent: 上限为 8（3 张续读卡 + 最多 5 条最近列表）", () => {
  assert.equal(recent.MAX_RECENT, 8);
  let list = [];
  for (let i = 1; i <= 10; i++) list = recent.recordRecent(list, { path: `D:\\a\\f${i}.md`, name: `f${i}.md`, kind: "md", size: i }, 1000 + i);
  assert.equal(list.length, 8);
  assert.equal(list[0].name, "f10.md");
  assert.equal(list[7].name, "f3.md");
});

test("recent: 旧版 6 条记录读取后仍是 6 条，不自动补新记录", () => {
  const legacy = [1, 2, 3, 4, 5, 6].map((i) => entry(i));
  const norm = recent.normalizeRecent(legacy);
  assert.equal(norm.length, 6);
  const next = recent.recordRecent(norm, { path: "D:\\x\\new.pdf", name: "new.pdf", kind: "pdf", size: 9 }, 5000);
  assert.equal(next.length, 7);
  const again = recent.recordRecent(next, { path: "D:\\x\\new2.txt", name: "new2.txt", kind: "txt", size: 9 }, 5001);
  assert.equal(again.length, 8);
  const more = recent.recordRecent(again, { path: "D:\\x\\ninth.md", name: "ninth.md", kind: "md", size: 9 }, 5002);
  assert.equal(more.length, 8);
  assert.equal(more[0].name, "ninth.md");
  assert.ok(!more.some((e) => e.name === "doc-1.md"));
});

test("recent: 再次打开移到最前并去重；position 与 kind 规范化；坏数据安全回退", () => {
  let list = [entry(1), entry(2), entry(3)];
  list = recent.recordRecent(list, { path: "D:\\课程资料\\操作系统\\doc-2.md", name: "doc-2.md", kind: "md", size: 105 }, 9000);
  assert.equal(list.length, 3);
  assert.equal(list[0].name, "doc-2.md");
  assert.equal(recent.normalizeRecent(null).length, 0);
  assert.equal(recent.normalizeRecent([{ path: "" }, 3, { name: "x" }]).length, 0);
  const n = recent.normalizeRecent([{ path: "D:\\a\\b.md", name: "b.md", kind: "MARKDOWN", at: "bad" }]);
  assert.equal(n[0].kind, "md");
  assert.equal(n[0].at, 0);
});

test("recent: 进度更新只影响已有记录；不改变排序", () => {
  const list = [entry(3), entry(2), entry(1)];
  const next = recent.updateRecentPosition(list, "d:\\课程资料\\操作系统\\doc-1.md", "已读 32%");
  assert.equal(next[2].position, "已读 32%");
  assert.deepEqual(next.map((e) => e.name), ["doc-3.md", "doc-2.md", "doc-1.md"]);
  assert.equal(recent.updateRecentPosition(list, "D:\\nope.md", "已读 1%"), list);
  const cleared = recent.updateRecentPosition(next, "D:\\课程资料\\操作系统\\doc-1.md", null);
  assert.equal(cleared[2].position, null);
});

test("recent: 移除与清空", () => {
  const list = [entry(3), entry(2), entry(1)];
  assert.equal(recent.removeRecent(list, "D:\\课程资料\\操作系统\\doc-2.md").length, 2);
  assert.equal(recent.removeRecent(list, "D:\\nope.md").length, 3);
});

test("favorites: 加星/取消与最近历史互不影响；去重与坏数据回退", () => {
  resetStorage();
  favorites.favoritesStore.reload();
  assert.deepEqual(favorites.useFavoritesFallback?.() ?? favorites.favoritesStore.get(), []);
  assert.equal(favorites.toggleFavorite({ path: "D:\\a\\x.md", name: "x.md", kind: "md", size: 10 }), true);
  assert.equal(favorites.isFavorite("d:/a/X.md"), true);
  assert.equal(favorites.toggleFavorite({ path: "D:\\a\\x.md", name: "x.md", kind: "md", size: 10 }), false);
  assert.equal(favorites.isFavorite("D:\\a\\x.md"), false);

  favorites.addFavorite({ path: "D:\\a\\y.pdf", name: "y.pdf", kind: "pdf", size: 20 });
  favorites.addFavorite({ path: "D:\\a\\y.pdf", name: "y.pdf", kind: "pdf", size: 20 });
  assert.equal(favorites.favoritesStore.get().length, 1);
  assert.equal(JSON.parse(mem.get(favorites.FAVORITES_KEY)).length, 1);
  assert.equal(recent.recordRecent([], { path: "D:\\a\\y.pdf", name: "y.pdf", kind: "pdf", size: 20 }, 1).length, 1);
  // 损坏数据回退为空，且不覆盖原键
  mem.set(favorites.FAVORITES_KEY, "{not json");
  favorites.favoritesStore.reload();
  assert.deepEqual(favorites.favoritesStore.get(), []);
  assert.equal(mem.get(favorites.FAVORITES_KEY), "{not json");
  favorites.removeFavorite("D:\\a\\y.pdf");
});

test("bookmarks: 新增/同位置检测/移除/移动/规范化/按路径隔离（忽略大小写与斜杠）", () => {
  resetStorage();
  bookmarks.bookmarksStore.reload();
  const path = "D:\\课程资料\\数据结构\\图的遍历.md";
  const b1 = bookmarks.addBookmark(path, { title: "小结", kind: "md", anchor: { headingId: "小结", headingTitle: "小结", scrollFrac: 0.62 } });
  assert.equal(bookmarks.bookmarksFor("d:/课程资料/数据结构/图的遍历.md").length, 1);
  assert.equal(bookmarks.findBookmarkAt(path, { headingId: "小结" })?.id, b1.id);
  assert.equal(bookmarks.findBookmarkAt(path, { headingId: "另一个标题" }), undefined);
  bookmarks.addBookmark(path, { title: "第 5 页", kind: "pdf", anchor: { page: 4, pageFrac: 0.2 } });
  const pg = bookmarks.addBookmark("D:\\a\\book.pdf", { title: "第 9 页", kind: "pdf", anchor: { page: 8, pageFrac: 0.5 } });
  assert.equal(bookmarks.bookmarksFor("D:\\a\\book.pdf").length, 1);
  assert.equal(bookmarks.findBookmarkAt("D:\\a\\book.pdf", { page: 8, pageFrac: 0.55 })?.id, pg.id);
  bookmarks.moveBookmark("D:\\a\\book.pdf", pg.id, { page: 11, pageFrac: 0.1 }, "第 12 页");
  assert.equal(bookmarks.bookmarksFor("D:\\a\\book.pdf")[0].anchor.page, 11);
  assert.equal(bookmarks.bookmarksFor("D:\\a\\book.pdf")[0].title, "第 12 页");
  bookmarks.removeBookmark(path, b1.id);
  assert.equal(bookmarks.bookmarksFor(path).length, 1);
  bookmarks.removeBookmark(path, bookmarks.bookmarksFor(path)[0].id);
  assert.equal(bookmarks.bookmarksFor(path).length, 0);
  assert.ok(!(bookmarks.pathKey(path) in bookmarks.bookmarksStore.get()));
  // 规范化：缺少有效 anchor 的条目被丢弃
  const norm = bookmarks.normalizeBookmarks({ "D:\\a\\b.md": [{ id: "x", title: "坏", anchor: {} }, { id: "ok", title: "好", anchor: { scrollFrac: 2 }, at: 1 }] });
  assert.equal(norm["d:\\a\\b.md"].length, 1);
  assert.equal(norm["d:\\a\\b.md"][0].anchor.scrollFrac, 1);
});

test("prefs: 默认跟随系统；字段夹取与非法值回退；持久化键正确", () => {
  resetStorage();
  prefs.prefsStore.reload();
  assert.deepEqual(prefs.prefsStore.get(), { theme: "system", fontSize: 18, lineHeight: 1.8, homeView: "list" });
  const n = prefs.normalizePrefs({ theme: "neon", fontSize: 99, lineHeight: 0.1, homeView: "mosaic" });
  assert.deepEqual(n, { theme: "system", fontSize: 22, lineHeight: 1.5, homeView: "list" });
  const n2 = prefs.normalizePrefs({ theme: "dark", fontSize: 4, lineHeight: 9, homeView: "grid" });
  assert.deepEqual(n2, { theme: "dark", fontSize: 15, lineHeight: 2.1, homeView: "grid" });
  prefs.updatePrefs({ theme: "light", fontSize: 20 });
  const saved = JSON.parse(mem.get(prefs.PREFS_KEY));
  assert.equal(saved.theme, "light");
  assert.equal(saved.fontSize, 20);
  assert.equal(saved.lineHeight, 1.8);
  prefs.updatePrefs({ theme: "system" });
  assert.equal(JSON.parse(mem.get(prefs.PREFS_KEY)).theme, "system");
});

test("store: 持久化关闭的 store 不写 localStorage；损坏 JSON 读取回退且不覆盖", () => {
  resetStorage();
  const s = storeMod.createStore("quire.unit.v1", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }), { persist: false });
  s.set({ n: 5 });
  assert.equal(mem.has("quire.unit.v1"), false);
  mem.set("quire.unit.v2", "[bad");
  const s2 = storeMod.createStore("quire.unit.v2", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }));
  assert.deepEqual(s2.get(), { n: 0 });
  assert.equal(mem.get("quire.unit.v2"), "[bad");
});

test("homeModel: 3+5 分段与边界（0/1–3/4–6/7–8/超过 8）", () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => entry(n - i, { at: 5000 + (n - i) }));
  for (const [n, cards, rows] of [
    [0, 0, 0],
    [1, 1, 0],
    [3, 3, 0],
    [4, 3, 1],
    [6, 3, 3],
    [7, 3, 4],
    [8, 3, 5],
  ]) {
    const s = homeModel.buildHomeSections(mk(n), { query: "", location: null, favoritesOnly: false });
    assert.equal(s.continueCards.length, cards, `n=${n} cards`);
    assert.equal(s.listRows.length, rows, `n=${n} rows`);
    assert.equal(s.browsing, false);
    assert.equal(s.visible.length, n);
  }
  const s8 = homeModel.buildHomeSections(mk(8), { query: "", location: null, favoritesOnly: false });
  assert.equal(s8.continueCards[0].name, "doc-8.md");
  assert.equal(s8.listRows[4].name, "doc-1.md");
  assert.equal(s8.continueCards[2].name, "doc-6.md");
  assert.equal(s8.listRows[0].name, "doc-5.md");
});

test("homeModel: 搜索（文件名/扩展名/kind/目录，大小写不敏感）与位置筛选合并为单一列表", () => {
  const list = [
    entry(1, { name: "城市漫步读书会年度总结.md", dir: "D:\\课程资料\\语文" }),
    entry(2, { name: "report.PDF", kind: "pdf", dir: "D:\\课程资料\\操作系统" }),
    entry(3, { name: "notes.txt", kind: "txt", dir: "D:\\下载\\tmp" }),
  ];
  const byExt = homeModel.buildHomeSections(list, { query: "pdf", location: null, favoritesOnly: false });
  assert.equal(byExt.browsing, true);
  assert.equal(byExt.continueCards.length, 0);
  assert.deepEqual(byExt.listRows.map((e) => e.name), ["report.PDF"]);
  const byDir = homeModel.buildHomeSections(list, { query: "下载", location: null, favoritesOnly: false });
  assert.deepEqual(byDir.listRows.map((e) => e.name), ["notes.txt"]);
  const byName = homeModel.buildHomeSections(list, { query: "读书会", location: null, favoritesOnly: false });
  assert.equal(byName.listRows.length, 1);
  const byLoc = homeModel.buildHomeSections(list, { query: "", location: "d:\\课程资料\\操作系统\\", favoritesOnly: false });
  assert.equal(byLoc.browsing, true);
  assert.deepEqual(byLoc.listRows.map((e) => e.name), ["report.PDF"]);
  const combo = homeModel.buildHomeSections(list, { query: "txt", location: "D:\\下载\\tmp", favoritesOnly: false });
  assert.equal(combo.listRows.length, 1);
  const none = homeModel.buildHomeSections(list, { query: "不存在的词", location: null, favoritesOnly: false });
  assert.equal(none.listRows.length, 0);
  assert.equal(none.browsing, true);
});

test("homeModel: 收藏过滤不影响历史；收藏路径去重", () => {
  const list = [entry(1), entry(2), entry(3)];
  const s = homeModel.buildHomeSections(list, { query: "", location: null, favoritesOnly: true, favoritePaths: ["D:\\课程资料\\操作系统\\doc-1.md", "D:\\课程资料\\操作系统\\doc-3.md"] });
  assert.equal(s.browsing, true);
  assert.deepEqual(s.listRows.map((e) => e.name), ["doc-3.md", "doc-1.md"]);
});

test("homeModel: 常用位置来自真实记录，去重、最多 3 个、不造假", () => {
  assert.deepEqual(homeModel.deriveLocations([]), []);
  const rec = [entry(1, { dir: "D:\\课程资料\\操作系统" }), entry(2, { dir: "D:\\课程资料\\操作系统\\" }), entry(3, { dir: "D:\\课程资料\\数据库" }), entry(4, { dir: "D:\\" }), entry(5, { dir: "D:\\读书笔记" })];
  const locs = homeModel.deriveLocations(rec, [{ dir: "C:\\Temp" }]);
  assert.equal(locs.length, 3);
  assert.deepEqual(locs.map((l) => l.label), ["课程资料 / 操作系统", "课程资料 / 数据库", "根目录"]);
  assert.equal(locs[0].dir, "D:\\课程资料\\操作系统");
});

test("homeModel: 同名文件的父目录展示自动加长直到可区分", () => {
  const A = { path: "D:\\A\\deep\\same.md", name: "same.md", dir: "D:\\A\\deep" };
  const B = { path: "D:\\B\\deep\\same.md", name: "same.md", dir: "D:\\B\\deep" };
  const C = { path: "D:\\A\\deep\\only.md", name: "only.md", dir: "D:\\A\\deep" };
  const all = [A, B, C];
  assert.equal(homeModel.displayLocation(A, all), "A / deep");
  assert.equal(homeModel.displayLocation(B, all), "B / deep");
  assert.equal(homeModel.displayLocation(C, all), "A / deep");
  const A2 = { path: "D:\\x\\m\\deep\\same.md", name: "same.md", dir: "D:\\x\\m\\deep" };
  const B2 = { path: "D:\\x\\n\\deep\\same.md", name: "same.md", dir: "D:\\x\\n\\deep" };
  assert.equal(homeModel.displayLocation(A2, [A2, B2]), "m / deep");
  assert.equal(homeModel.displayLocation(B2, [A2, B2]), "n / deep");
  // 末两级完全相同时继续加长到可区分
  const A3 = { path: "D:\\x\\m\\deep\\same.md", name: "same.md", dir: "D:\\x\\m\\deep" };
  const B3 = { path: "D:\\y\\m\\deep\\same.md", name: "same.md", dir: "D:\\y\\m\\deep" };
  assert.equal(homeModel.displayLocation(A3, [A3, B3]), "x / m / deep");
  assert.equal(homeModel.displayLocation(B3, [A3, B3]), "y / m / deep");
});

test("thumbnails: 仅接受同一或更新的快照；移除/清空；图片预算淘汰最早", () => {
  thumbnails.clearThumbs();
  thumbnails.registerTextThumb("D:\\a\\x.md", 10, { eyebrow: "e", title: "新", lines: ["a"] });
  thumbnails.registerTextThumb("D:\\a\\x.md", 5, { eyebrow: "e", title: "旧", lines: ["b"] });
  assert.equal(thumbnails.peekThumb("d:/a/x.md").title, "新");
  thumbnails.registerTextThumb("D:\\a\\x.md", 12, { eyebrow: "e", title: "更新", lines: ["c"] });
  assert.equal(thumbnails.peekThumb("D:\\a\\x.md").title, "更新");
  thumbnails.removeThumb("D:\\a\\x.md");
  assert.equal(thumbnails.peekThumb("D:\\a\\x.md"), null);
  // 预览（负 id）可覆盖真实快照，真实旧快照不能覆盖预览
  thumbnails.registerTextThumb("D:\\a\\y.md", 20, { eyebrow: "e", title: "real", lines: [] });
  thumbnails.registerTextThumb("D:\\a\\y.md", -1, { eyebrow: "e", title: "demo", lines: [] });
  assert.equal(thumbnails.peekThumb("D:\\a\\y.md").title, "demo");
  thumbnails.registerTextThumb("D:\\a\\y.md", 21, { eyebrow: "e", title: "real2", lines: [] });
  assert.equal(thumbnails.peekThumb("D:\\a\\y.md").title, "demo");
  thumbnails.clearThumbs();
  // 图片预算：每张 dataURL 约 4MB 文本 → 解码约 3MB，两张即超 8MB，最早一张被淘汰
  const big = "data:image/jpeg;base64," + "A".repeat(4 * 1024 * 1024);
  thumbnails.registerImageThumb("D:\\a\\1.pdf", 1, big);
  thumbnails.registerImageThumb("D:\\a\\2.pdf", 2, big);
  thumbnails.registerImageThumb("D:\\a\\3.pdf", 3, big);
  const stats = thumbnails.thumbnailStats();
  assert.ok(stats.count <= 2, `count=${stats.count}`);
  assert.ok(stats.decodeBytes <= thumbnails.THUMB_DECODE_BUDGET_BYTES);
  assert.equal(thumbnails.peekThumb("D:\\a\\3.pdf")?.type, "image");
  thumbnails.clearThumbs();
  assert.deepEqual(thumbnails.thumbnailStats(), { count: 0, decodeBytes: 0 });
});