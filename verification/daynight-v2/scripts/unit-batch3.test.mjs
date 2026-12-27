// Batch-3 focused unit tests: thumbnail generations/cancel + memory stats, store write-failure/corrupt/reload.
// Run via verification/daynight-v2/scripts/run-unit-batch3.mjs (builds with Vite SSR then node --test).
import test from "node:test";
import assert from "node:assert/strict";
import * as thumbs from "../../../src/lib/thumbnails.ts";
import * as storeMod from "../../../src/lib/store.ts";

const mem = new Map();
let failWrites = false;
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => {
    if (failWrites) {
      const e = new Error("QuotaExceededError: simulated write failure");
      e.name = "QuotaExceededError";
      throw e;
    }
    mem.set(k, String(v));
  },
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};

const b64 = (bytes) => "data:image/jpeg;base64," + Buffer.alloc(bytes, 7).toString("base64");
const pdfA = "D:\\课程资料\\论文\\a.pdf";
const pdfB = "D:\\课程资料\\论文\\b.pdf";
const pdfC = "D:\\课程资料\\论文\\c.pdf";

test("thumbnails: clearThumbs 后旧任务票据与无票据迟到写入都不能回填，新任务可写", () => {
  thumbs.clearThumbs();
  const ticket = thumbs.beginImageThumbTask(pdfA, 101);
  assert.equal(thumbs.isImageThumbTaskCurrent(ticket), true);
  thumbs.clearThumbs();
  assert.equal(thumbs.isImageThumbTaskCurrent(ticket), false, "ticket must be stale after clearThumbs");
  assert.equal(thumbs.registerImageThumb(pdfA, 101, b64(64), { ticket, width: 64, height: 64 }), false);
  assert.equal(thumbs.registerImageThumb(pdfA, 101, b64(64)), false, "legacy late write for cleared doc must be blocked");
  assert.equal(thumbs.peekThumb(pdfA), null);
  assert.equal(thumbs.thumbnailMemoryStats().count, 0);
  const fresh = thumbs.beginImageThumbTask(pdfA, 102);
  assert.equal(thumbs.registerImageThumb(pdfA, 102, b64(80), { ticket: fresh, width: 80, height: 80 }), true);
  assert.equal(thumbs.peekThumb(pdfA)?.type, "image");
  assert.equal(thumbs.thumbnailMemoryStats().count, 1);
  assert.equal(thumbs.registerImageThumb(pdfA, 102, b64(80), { ticket: fresh, width: 80, height: 80 }), false, "ticket is single-use");
  thumbs.clearThumbs();
});

test("thumbnails: removeThumb 作废在途任务，旧票据与旧 docId 无票据均拒绝，新任务正常", () => {
  thumbs.clearThumbs();
  const t = thumbs.beginImageThumbTask(pdfB, 201);
  assert.equal(thumbs.registerImageThumb(pdfB, 201, b64(40), { ticket: t, width: 40, height: 40 }), true);
  thumbs.removeThumb(pdfB);
  assert.equal(thumbs.peekThumb(pdfB), null);
  // 移除后同 docId 旧内容不能回填
  assert.equal(thumbs.registerImageThumb(pdfB, 201, b64(40)), false);
  // 在途任务在 removeThumb 之后完成
  const t2 = thumbs.beginImageThumbTask(pdfB, 202);
  thumbs.removeThumb(pdfB);
  assert.equal(thumbs.isImageThumbTaskCurrent(t2), false);
  assert.equal(thumbs.registerImageThumb(pdfB, 202, b64(40), { ticket: t2, width: 40, height: 40 }), false);
  assert.equal(thumbs.peekThumb(pdfB), null);
  const t3 = thumbs.beginImageThumbTask(pdfB, 203);
  assert.equal(thumbs.registerImageThumb(pdfB, 203, b64(90), { ticket: t3, width: 90, height: 90 }), true);
  assert.equal(thumbs.thumbnailMemoryStats().count, 1);
  thumbs.clearThumbs();
});

test("thumbnails: 同路径新任务替换旧任务；A→B→A；关闭(cancel)后重开", () => {
  thumbs.clearThumbs();
  const tOld = thumbs.beginImageThumbTask(pdfA, 301);
  const tNew = thumbs.beginImageThumbTask(pdfA, 302);
  assert.equal(thumbs.isImageThumbTaskCurrent(tOld), false, "new task invalidates previous ticket");
  assert.equal(thumbs.registerImageThumb(pdfA, 302, b64(120), { ticket: tNew, width: 120, height: 120 }), true);
  assert.equal(thumbs.registerImageThumb(pdfA, 301, b64(30), { ticket: tOld, width: 30, height: 30 }), false, "old task cannot overwrite newer content");
  const statsA = thumbs.thumbnailMemoryStats();
  assert.equal(statsA.compressedBytes, thumbs.compressedByteLength(b64(120)));
  // A -> B -> A（另一路径任务不干扰，A 重新打开需新票）
  const tB = thumbs.beginImageThumbTask(pdfB, 303);
  assert.equal(thumbs.registerImageThumb(pdfB, 303, b64(70), { ticket: tB, width: 70, height: 70 }), true);
  thumbs.cancelImageThumbTasks(pdfA); // like closing tab A
  assert.equal(thumbs.isImageThumbTaskCurrent(tNew), false);
  // 关闭标签后旧任务迟到不能回填已空的 A
  assert.equal(thumbs.registerImageThumb(pdfA, 302, b64(120), { ticket: tNew, width: 120, height: 120 }), false);
  const tReopen = thumbs.beginImageThumbTask(pdfA, 304);
  assert.equal(thumbs.registerImageThumb(pdfA, 304, b64(150), { ticket: tReopen, width: 150, height: 150 }), true);
  assert.equal(thumbs.thumbnailMemoryStats().count, 2);
  assert.ok(thumbs.peekThumb(pdfB));
  thumbs.clearThumbs();
});

test("thumbnails: 压缩字节与解码内存分开统计；无尺寸回退；预算按解码成本淘汰", () => {
  thumbs.clearThumbs();
  const url1 = b64(4000); // compressed 4000 bytes; 800x600 RGBA = 1,920,000 decode bytes
  assert.equal(thumbs.compressedByteLength(url1), 4000);
  assert.equal(thumbs.estimateDecodeBytes(url1, 800, 600), 800 * 600 * 4);
  assert.equal(thumbs.estimateDecodeBytes(url1), 4000);
  const t1 = thumbs.beginImageThumbTask(pdfA, 401);
  assert.equal(thumbs.registerImageThumb(pdfA, 401, url1, { ticket: t1, width: 800, height: 600 }), true);
  let s = thumbs.thumbnailMemoryStats();
  assert.deepEqual(s, { count: 1, compressedBytes: 4000, decodeBytes: 1_920_000 });
  assert.deepEqual(thumbs.thumbnailStats(), { count: 1, decodeBytes: 1_920_000 });
  // 1400x1000 = 5,600,000 decode; total 7,520,000 <= 8,388,608 budget -> both kept
  const url2 = b64(5000);
  const t2 = thumbs.beginImageThumbTask(pdfB, 402);
  assert.equal(thumbs.registerImageThumb(pdfB, 402, url2, { ticket: t2, width: 1400, height: 1000 }), true);
  s = thumbs.thumbnailMemoryStats();
  assert.equal(s.count, 2);
  assert.equal(s.compressedBytes, 9000);
  assert.equal(s.decodeBytes, 1_920_000 + 5_600_000);
  // third: 900x600 = 2,160,000 => exceeds budget; oldest image (A) evicted by decode cost, not compressed length
  const url3 = b64(500);
  const t3 = thumbs.beginImageThumbTask(pdfC, 403);
  assert.equal(thumbs.registerImageThumb(pdfC, 403, url3, { ticket: t3, width: 900, height: 600 }), true);
  s = thumbs.thumbnailMemoryStats();
  assert.equal(s.count, 2);
  assert.equal(thumbs.peekThumb(pdfA), null, "oldest image evicted");
  assert.ok(thumbs.peekThumb(pdfB));
  assert.ok(thumbs.peekThumb(pdfC));
  assert.equal(s.compressedBytes, 5000 + 500);
  assert.equal(s.decodeBytes, 5_600_000 + 2_160_000);
  // replacing same key keeps stats consistent (no double counting)
  const t4 = thumbs.beginImageThumbTask(pdfB, 404);
  assert.equal(thumbs.registerImageThumb(pdfB, 404, url3, { ticket: t4, width: 100, height: 100 }), true);
  s = thumbs.thumbnailMemoryStats();
  assert.equal(s.count, 2);
  assert.equal(s.compressedBytes, 500 + 500);
  assert.equal(s.decodeBytes, 2_160_000 + 40_000);
  // over-budget single image rejected without touching stats
  const t5 = thumbs.beginImageThumbTask(pdfB, 410);
  assert.equal(thumbs.registerImageThumb(pdfB, 410, b64(100), { ticket: t5, width: 4000, height: 3000 }), false);
  assert.equal(thumbs.thumbnailMemoryStats().count, 2);
  thumbs.clearThumbs();
  assert.deepEqual(thumbs.thumbnailMemoryStats(), { count: 0, compressedBytes: 0, decodeBytes: 0 });
  assert.deepEqual(thumbs.thumbnailStats(), { count: 0, decodeBytes: 0 });
});

test("store: 写失败保留会话数据并标记 dirty；reload 不覆盖；retry 恢复后写盘", () => {
  mem.clear(); failWrites = false;
  const s = storeMod.createStore("quire.unit.t1", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }));
  s.set({ n: 1 });
  assert.equal(mem.get("quire.unit.t1"), '{"n":1}');
  assert.deepEqual(s.status(), { dirty: false, writeError: null });
  failWrites = true;
  s.set({ n: 5 });
  assert.deepEqual(s.get(), { n: 5 }, "session value kept after failed write");
  assert.equal(s.status().dirty, true);
  assert.match(s.status().writeError || "", /QuotaExceeded|simulated/);
  assert.equal(mem.get("quire.unit.t1"), '{"n":1}', "failed write must not overwrite last good disk value");
  // reload after failure must keep recoverable session state instead of reverting to disk
  s.reload();
  assert.deepEqual(s.get(), { n: 5 });
  assert.equal(s.status().dirty, true);
  // retry while storage still failing -> false, data/status intact
  assert.equal(s.retry(), false);
  assert.deepEqual(s.get(), { n: 5 });
  assert.equal(s.status().dirty, true);
  assert.equal(mem.get("quire.unit.t1"), '{"n":1}');
  // storage recovered -> retry writes session value and clears dirty
  failWrites = false;
  assert.equal(s.retry(), true);
  assert.deepEqual(s.status(), { dirty: false, writeError: null });
  assert.equal(mem.get("quire.unit.t1"), '{"n":5}');
  // clean reload now reads disk normally
  mem.set("quire.unit.t1", '{"n":9}');
  s.reload();
  assert.deepEqual(s.get(), { n: 9 });
  assert.equal(s.status().dirty, false);
});

test("store: 损坏 JSON 回退默认且不覆盖原键；正常 set 后写回；订阅收到通知", () => {
  mem.clear(); failWrites = false;
  mem.set("quire.unit.t2", "{not json");
  const s = storeMod.createStore("quire.unit.t2", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }));
  assert.deepEqual(s.get(), { n: 0 });
  assert.equal(mem.get("quire.unit.t2"), "{not json", "corrupt raw must stay untouched on read/reload");
  s.reload();
  assert.deepEqual(s.get(), { n: 0 });
  assert.equal(mem.get("quire.unit.t2"), "{not json");
  let notified = 0;
  const unsub = s.subscribe(() => { notified++; });
  s.set({ n: 7 });
  assert.equal(s.get().n, 7);
  assert.equal(notified, 1);
  assert.equal(mem.get("quire.unit.t2"), '{"n":7}');
  assert.deepEqual(s.status(), { dirty: false, writeError: null });
  unsub();
  s.set({ n: 8 });
  assert.equal(notified, 1);
});

test("store: 首次即写失败（无旧盘值）+ 持久化关闭 store 不计 dirty", () => {
  mem.clear(); failWrites = true;
  const s = storeMod.createStore("quire.unit.t3", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }));
  s.set({ n: 3 });
  assert.deepEqual(s.get(), { n: 3 });
  assert.equal(s.status().dirty, true);
  assert.equal(mem.has("quire.unit.t3"), false);
  s.reload();
  assert.deepEqual(s.get(), { n: 3 });
  failWrites = false;
  assert.equal(s.retry(), true);
  assert.equal(mem.get("quire.unit.t3"), '{"n":3}');
  failWrites = false;
  const memStore = storeMod.createStore("quire.unit.t4", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }), { persist: false });
  failWrites = true;
  memStore.set({ n: 2 });
  assert.deepEqual(memStore.status(), { dirty: false, writeError: null });
  assert.equal(mem.has("quire.unit.t4"), false);
  failWrites = false;
});