// 进度持久化模块单元测试（src/lib/progress.ts）。
// 运行：node verification/reading-v3/scripts/run-unit-progress.mjs
// 覆盖：空键 / 正常保存与重启 / 写失败（配额）/ 下一次读取失败（保护旧表、恢复后合并）/
//       损坏 JSON 与结构损坏（原始串保留、备份修复）/ 读失败与结构损坏的区分 / 删除 / 裁剪 / 多窗口合并 / 字段归一化 / 默认实例导出。
import test from "node:test";
import assert from "node:assert/strict";
import {
  PROGRESS_KEY,
  CORRUPT_BACKUP_KEY,
  MAX_ENTRIES,
  progressKey,
  normalizeProgressRecord,
  createProgressStore,
  progressStore,
  getProgress,
  loadProgress,
  saveProgress,
  patchProgress,
  removeProgress,
  retryProgress,
  repairCorruptProgress,
  getProgressStatus,
  subscribeProgress,
  getCorruptProgress,
} from "../../../src/lib/progress.ts";

/** 可控故障的假 localStorage：faults.get / faults.set 为 0=正常，Infinity=始终失败，n=接下来 n 次失败。 */
function makeStorage(initial = {}) {
  const mem = new Map(Object.entries(initial));
  const faults = { get: 0, set: 0 };
  const calls = { get: 0, set: 0, keys: [] };
  return {
    mem,
    faults,
    calls,
    getItem(k) {
      calls.get++;
      if (faults.get > 0) {
        faults.get -= 1;
        throw new Error("SecurityError: simulated read failure");
      }
      return mem.has(k) ? mem.get(k) : null;
    },
    setItem(k, v) {
      calls.set++;
      calls.keys.push(k);
      if (faults.set > 0) {
        faults.set -= 1;
        const e = new Error("QuotaExceededError: simulated write failure");
        e.name = "QuotaExceededError";
        throw e;
      }
      mem.set(k, String(v));
    },
    removeItem(k) {
      mem.delete(k);
    },
    raw(key = PROGRESS_KEY) {
      return mem.has(key) ? mem.get(key) : null;
    },
    json(key = PROGRESS_KEY) {
      const r = mem.get(key);
      return r == null ? null : JSON.parse(r);
    },
  };
}

const A = "D:\\学习\\算法\\图的遍历.md";
const B = "D:\\学习\\算法\\动态规划.md";
const keyA = progressKey(A);
const keyB = progressKey(B);

function seeded() {
  // 旧版 Reader 直接存 path.toLowerCase()，这里用同样的键形态预置 A、B 两份进度。
  return makeStorage({
    [PROGRESS_KEY]: JSON.stringify({
      [keyA]: { scrollFrac: 0.1, headingId: "h-小结", at: 1000 },
      [keyB]: { page: 7, at: 900 },
    }),
  });
}


test("空键：没有记录时 get 返回 null、不脏；保存后落盘且状态干净", () => {
  const st = makeStorage();
  const store = createProgressStore(() => st);
  assert.equal(store.get(A), null);
  assert.equal(store.status().dirty, false);
  assert.equal(store.status().corrupt, false);
  assert.equal(store.status().readBlocked, false);
  assert.equal(store.status().reason, null);
  assert.equal(st.calls.set, 0, "仅读取不应写盘");

  const r = store.patch(A, { scrollFrac: 0.42, headingId: "h-小结-1", at: 2000 });
  assert.equal(r.saved, true);
  assert.equal(r.entry.headingId, "h-小结-1");
  assert.equal(store.status().dirty, false);
  assert.equal(store.status().reason, null);
  assert.deepEqual(st.json(), { [keyA]: { scrollFrac: 0.42, headingId: "h-小结-1", at: 2000 } });

  // 空白串也算空键
  const blank = makeStorage({ [PROGRESS_KEY]: "   " });
  const s2 = createProgressStore(() => blank);
  assert.equal(s2.get(A), null);
  assert.equal(s2.status().corrupt, false);
  assert.equal(s2.patch(A, { page: 3, at: 1 }).saved, true);
  assert.deepEqual(blank.json(), { [keyA]: { page: 3, at: 1 } });
});

test("正常保存：B 保留，A 更新为新标题；重启（新实例）后可回跳", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  assert.equal(store.get(B).page, 7);
  assert.equal(store.get(A).headingId, "h-小结");

  const r = store.patch(A, { scrollFrac: 0.55, headingId: "h-小结-1", at: 2000 });
  assert.equal(r.saved, true);
  assert.equal(r.status.dirty, false);
  assert.equal(store.get(A).headingId, "h-小结-1");
  assert.equal(store.get(B).page, 7, "保存 A 后 B 仍在会话中");
  const disk = st.json();
  assert.equal(disk[keyA].headingId, "h-小结-1");
  assert.deepEqual(disk[keyB], { page: 7, at: 900 }, "B 在磁盘上保持原值");

  // 模拟重启：全新实例只从 localStorage 读取
  const restarted = createProgressStore(() => st);
  assert.equal(restarted.get(A).headingId, "h-小结-1");
  assert.equal(restarted.get(A).scrollFrac, 0.55);
  assert.equal(restarted.get(B).page, 7);
  assert.equal(restarted.status().dirty, false);
});

test("写入抛配额异常：会话保留新位置并提示未保存；重试成功后才清提示", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  store.get(B); // 正常加载旧表
  const before = st.raw();

  st.faults.set = Infinity; // 只让写入失败，读取始终可用
  const r = store.patch(A, { scrollFrac: 0.55, headingId: "h-小结-1", at: 2000 });
  assert.equal(r.saved, false);
  assert.equal(store.get(A).headingId, "h-小结-1", "会话保留新位置");
  assert.equal(store.get(B).page, 7, "其他文档不受影响");
  const s = store.status();
  assert.equal(s.dirty, true);
  assert.equal(s.reason, "write");
  assert.equal(s.readBlocked, false);
  assert.equal(s.corrupt, false);
  assert.match(s.error ?? "", /QuotaExceededError/);
  assert.match(s.message ?? "", /阅读进度未保存/);
  assert.equal(st.raw(), before, "写失败时磁盘保持旧表（A 旧标题、B 原值）");
  assert.equal(st.json()[keyA].headingId, "h-小结");

  // 仍然失败时 retry 不清提示
  assert.equal(store.retry(), false);
  assert.equal(store.status().dirty, true);
  assert.equal(store.get(A).headingId, "h-小结-1");

  // 故障解除 → retry 成功 → 提示清除，磁盘合并为 A 新 + B 原值
  st.faults.set = 0;
  assert.equal(store.retry(), true);
  const s2 = store.status();
  assert.equal(s2.dirty, false);
  assert.equal(s2.reason, null);
  assert.equal(s2.error, null);
  assert.equal(s2.message, null);
  const disk = st.json();
  assert.equal(disk[keyA].headingId, "h-小结-1");
  assert.deepEqual(disk[keyB], { page: 7, at: 900 });

  // 重启后仍能回跳
  const restarted = createProgressStore(() => st);
  assert.equal(restarted.get(A).headingId, "h-小结-1");
  assert.equal(restarted.get(B).page, 7);
});

test("仅下一次读取失败、写入可用：不覆盖旧表（B 不消失），读取恢复后合并 A，B 保持原值", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  store.get(B);
  const before = st.raw();
  const setCallsBefore = st.calls.set;

  st.faults.get = 1; // 仅下一次读取失败
  const r = store.patch(A, { scrollFrac: 0.7, headingId: "h-小结-1", at: 3000 });
  assert.equal(r.saved, false);
  assert.equal(st.calls.set, setCallsBefore, "读取旧表失败时绝不能写盘");
  assert.equal(st.raw(), before, "旧表原样保留（B 还在）");
  const s = store.status();
  assert.equal(s.dirty, true);
  assert.equal(s.readBlocked, true);
  assert.equal(s.corrupt, false);
  assert.equal(s.reason, "read");
  assert.match(s.message ?? "", /保护旧进度/);
  // 会话仍然显示新位置，且旧表里的 B 仍可读（来自上次成功读取的基线）
  assert.equal(store.get(A).headingId, "h-小结-1");
  assert.equal(store.get(B).page, 7);

  // 下一次读取已恢复：retry 重新读盘（含 B）→ 合并待写 A → 写回
  assert.equal(store.retry(), true);
  const s2 = store.status();
  assert.equal(s2.dirty, false);
  assert.equal(s2.readBlocked, false);
  assert.equal(s2.reason, null);
  const disk = st.json();
  assert.equal(disk[keyA].headingId, "h-小结-1");
  assert.equal(disk[keyA].scrollFrac, 0.7);
  assert.deepEqual(disk[keyB], { page: 7, at: 900 }, "B 保持原值");

  // 重启后两份都在
  const restarted = createProgressStore(() => st);
  assert.equal(restarted.get(A).headingId, "h-小结-1");
  assert.equal(restarted.get(B).page, 7);
});

test("读取受阻后再次保存（不调用 retry）：读取恢复时自动合并，B 保持原值", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  store.get(B);
  st.faults.get = 2; // 本次 persist 的读取失败
  assert.equal(store.patch(A, { scrollFrac: 0.7, headingId: "h-小结-1", at: 3000 }).saved, false);
  assert.equal(store.status().readBlocked, true);
  // 读取恢复，再保存一次（新位置）
  st.faults.get = 0;
  const r2 = store.patch(A, { scrollFrac: 0.8, headingId: "h-小结-1", at: 4000 });
  assert.equal(r2.saved, true);
  const disk = st.json();
  assert.equal(disk[keyA].scrollFrac, 0.8, "会话里更新的操作覆盖旧待写值");
  assert.deepEqual(disk[keyB], { page: 7, at: 900 });
});

test("启动时读取就失败：不把其他文档当空表覆盖；恢复后合并", () => {
  const st = seeded();
  const before = st.raw();
  st.faults.get = Infinity;
  const store = createProgressStore(() => st);
  assert.equal(store.get(A), null);
  assert.equal(store.status().readBlocked, true);
  assert.equal(store.status().corrupt, false);
  assert.equal(store.status().dirty, false, "还没改任何东西，不算未保存");
  const r = store.patch(A, { scrollFrac: 0.3, headingId: "h-小结-1", at: 5000 });
  assert.equal(r.saved, false);
  assert.equal(st.raw(), before, "读取失败期间绝不写盘");
  assert.equal(store.get(A).headingId, "h-小结-1");
  st.faults.get = 0;
  assert.equal(store.retry(), true);
  const disk = st.json();
  assert.equal(disk[keyA].headingId, "h-小结-1");
  assert.deepEqual(disk[keyB], { page: 7, at: 900 });
});

test("原键是损坏的 JSON：普通保存不覆盖原始串，有明确恢复办法（备份到独立键后重建）", () => {
  const corruptRaw = '{"D:\\\\学习\\\\算法\\\\图的遍历.md": {"headingId": "h-小结", "at": 1'; // 截断的 JSON
  const st = makeStorage({ [PROGRESS_KEY]: corruptRaw });
  const store = createProgressStore(() => st);

  assert.equal(store.get(A), null, "损坏时不能把猜测当成可恢复位置");
  const s0 = store.status();
  assert.equal(s0.corrupt, true);
  assert.equal(s0.dirty, false);
  assert.equal(s0.readBlocked, false);
  assert.equal(s0.reason, "corrupt");
  assert.equal(s0.corruptRaw, corruptRaw);
  assert.equal(store.corruptInfo().raw, corruptRaw);

  // 普通保存路径：不写主键、不覆盖原始串，会话保留新位置并标记未保存
  const r = store.patch(A, { scrollFrac: 0.9, headingId: "h-小结-1", at: 6000 });
  assert.equal(r.saved, false);
  assert.equal(st.raw(), corruptRaw, "原始损坏串必须原样保留在原键");
  assert.equal(st.raw(CORRUPT_BACKUP_KEY), null, "普通保存不得偷偷写备份键");
  assert.equal(store.get(A).headingId, "h-小结-1");
  const s1 = store.status();
  assert.equal(s1.corrupt, true);
  assert.equal(s1.dirty, true);
  assert.equal(s1.reason, "corrupt");
  assert.match(s1.message ?? "", /损坏/);

  // retry 不会覆盖损坏数据
  assert.equal(store.retry(), false);
  assert.equal(st.raw(), corruptRaw);
  assert.equal(store.status().corrupt, true);

  // 显式修复：先备份原始串到独立键，再以当前会话/新表重建主键
  const rep = store.repairCorrupt();
  assert.equal(rep.ok, true);
  assert.equal(rep.backupKey, CORRUPT_BACKUP_KEY);
  assert.equal(rep.error, null);
  assert.equal(st.raw(CORRUPT_BACKUP_KEY), corruptRaw, "原始串已完整备份");
  const rebuilt = st.json();
  assert.equal(rebuilt[keyA].headingId, "h-小结-1", "会话里的新位置进入重建表");
  assert.equal(rebuilt[keyA].scrollFrac, 0.9);
  const s2 = store.status();
  assert.equal(s2.corrupt, false);
  assert.equal(s2.dirty, false);
  assert.equal(s2.reason, null);
  assert.equal(s2.corruptRaw, null);
  assert.equal(store.corruptInfo(), null);
  assert.equal(store.get(A).headingId, "h-小结-1");

  // 修复后普通保存恢复正常
  assert.equal(store.patch(A, { scrollFrac: 1, headingId: "h-小结-1", at: 7000 }).saved, true);
  assert.equal(st.json()[keyA].scrollFrac, 1);
});

test("修复时备份写入失败：不动主键，仍保持损坏状态", () => {
  const corruptRaw = "not json at all";
  const st = makeStorage({ [PROGRESS_KEY]: corruptRaw });
  const store = createProgressStore(() => st);
  store.get(A);
  store.patch(A, { page: 2, at: 1 });
  st.faults.set = Infinity;
  const rep = store.repairCorrupt();
  assert.equal(rep.ok, false);
  assert.equal(rep.backupKey, null);
  assert.match(rep.error ?? "", /备份/);
  assert.equal(st.raw(), corruptRaw, "备份失败时主键原样保留");
  assert.equal(store.status().corrupt, true);

  st.faults.set = 0;
  const rep2 = store.repairCorrupt();
  assert.equal(rep2.ok, true);
  assert.equal(st.raw(CORRUPT_BACKUP_KEY), corruptRaw);
  assert.deepEqual(st.json(), { [keyA]: { page: 2, at: 1 } });
});

test("结构损坏：顶层不是对象 / 条目不是对象；可读条目在修复时抢救，未知内容不静默丢", () => {
  // 1) 顶层是数组
  const arr = makeStorage({ [PROGRESS_KEY]: "[1,2,3]" });
  const s1 = createProgressStore(() => arr);
  assert.equal(s1.get(A), null);
  assert.equal(s1.status().corrupt, true);
  assert.equal(s1.status().readBlocked, false);
  assert.equal(s1.patch(A, { page: 1, at: 10 }).saved, false);
  assert.equal(arr.raw(), "[1,2,3]");
  const rep1 = s1.repairCorrupt();
  assert.equal(rep1.ok, true);
  assert.equal(arr.raw(CORRUPT_BACKUP_KEY), "[1,2,3]");
  assert.deepEqual(arr.json(), { [keyA]: { page: 1, at: 10 } });

  // 2) 条目不是对象（部分可读）
  const C = "D:\\笔记\\c.txt";
  const keyC = progressKey(C);
  const partialRaw = JSON.stringify({
    [keyA]: { scrollFrac: 0.2, headingId: "h-old", at: 100 },
    [keyC]: { page: 4, at: 50 },
    [keyB]: 7,
  });
  const part = makeStorage({ [PROGRESS_KEY]: partialRaw });
  const s2 = createProgressStore(() => part);
  assert.equal(s2.get(A), null, "损坏表整体不可信，不直接当恢复位置");
  assert.equal(s2.status().corrupt, true);
  s2.patch(A, { scrollFrac: 0.6, headingId: "h-new", at: 200 });
  assert.equal(part.raw(), partialRaw, "原始串保留");
  const rep2 = s2.repairCorrupt();
  assert.equal(rep2.ok, true);
  assert.equal(part.raw(CORRUPT_BACKUP_KEY), partialRaw);
  const rebuilt = part.json();
  assert.equal(rebuilt[keyA].headingId, "h-new", "会话里更新的用户操作优先于抢救出的旧条目");
  assert.deepEqual(rebuilt[keyC], { page: 4, at: 50 }, "可读的旧条目被抢救");
  assert.equal(rebuilt[keyB], undefined, "非对象条目无法抢救（整表仍视为损坏并已备份原串）");
});

test("区分四类情况：空键 / 读取失败 / 结构损坏 / 写入失败 互不混淆", () => {
  // 读取失败 ≠ 损坏
  const stRead = seeded();
  const sRead = createProgressStore(() => stRead);
  stRead.faults.get = Infinity;
  // 新实例启动时读取失败
  const blocked = createProgressStore(() => stRead);
  blocked.get(A);
  assert.deepEqual(
    { corrupt: blocked.status().corrupt, readBlocked: blocked.status().readBlocked, dirty: blocked.status().dirty },
    { corrupt: false, readBlocked: true, dirty: false },
  );
  // 结构损坏 ≠ 读取失败
  const stCorrupt = makeStorage({ [PROGRESS_KEY]: "{" });
  const sCorrupt = createProgressStore(() => stCorrupt);
  sCorrupt.get(A);
  assert.deepEqual(
    { corrupt: sCorrupt.status().corrupt, readBlocked: sCorrupt.status().readBlocked },
    { corrupt: true, readBlocked: false },
  );
  // 写入失败 ≠ 损坏 / 读取受阻
  assert.equal(sRead.status().corrupt, false);
  stRead.faults.get = 0;
  stRead.faults.set = Infinity;
  const w = sRead.patch(A, { scrollFrac: 0.3, at: 50 });
  assert.equal(w.saved, false);
  assert.deepEqual(
    { corrupt: sRead.status().corrupt, readBlocked: sRead.status().readBlocked, dirty: sRead.status().dirty, reason: sRead.status().reason },
    { corrupt: false, readBlocked: false, dirty: true, reason: "write" },
  );
});

test("remove：删除待写生效；写失败时保留待删除，读取恢复后旧值不会复活", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  store.get(B);

  // 写失败时删除 A：会话立刻看不到 A，磁盘仍是旧表
  st.faults.set = Infinity;
  const r = store.remove(A);
  assert.equal(r.saved, false);
  assert.equal(r.entry, null);
  assert.equal(store.get(A), null);
  assert.equal(store.get(B).page, 7);
  assert.equal(store.status().dirty, true);
  assert.equal(st.json()[keyA].headingId, "h-小结", "写失败时磁盘未变");
  // 写失败期间又恢复 A：待删除作废
  st.faults.set = 0;
  store.patch(A, { scrollFrac: 0.2, at: 4000 });
  assert.equal(st.json()[keyA].scrollFrac, 0.2);
  assert.equal(store.status().dirty, false);

  // 读取失败 + 删除：不写盘；恢复后 A 被删、B 保留
  store.get(B);
  st.faults.get = Infinity;
  const r2 = store.remove(A);
  assert.equal(r2.saved, false);
  assert.equal(store.get(A), null);
  assert.equal(store.status().readBlocked, true);
  assert.equal(st.json()[keyA].scrollFrac, 0.2, "读失败期间不写盘");
  st.faults.get = 0;
  assert.equal(store.retry(), true);
  const disk = st.json();
  assert.equal(disk[keyA], undefined, "待删除生效，A 不会被磁盘旧值复活");
  assert.deepEqual(disk[keyB], { page: 7, at: 900 });

  // 删除不存在的文档：不写盘
  const callsBefore = st.calls.set;
  const r3 = store.remove("D:\\不存在.pdf");
  assert.equal(r3.saved, true);
  assert.equal(st.calls.set, callsBefore);
});

test("多实例（多窗口）合并：不覆盖别人的新写入", () => {
  const st = seeded();
  const w1 = createProgressStore(() => st);
  const w2 = createProgressStore(() => st);
  assert.equal(w1.get(A).headingId, "h-小结"); // w1 加载
  assert.equal(w2.get(A).headingId, "h-小结"); // w2 加载
  const C = "D:\\笔记\\c.txt";

  assert.equal(w1.patch(C, { scrollFrac: 0.5, at: 5000 }).saved, true);
  // w2 不知道 C，但保存 B 时必须先重新读盘再合并，C 不能被抹掉
  assert.equal(w2.patch(B, { page: 9, at: 6000 }).saved, true);
  const disk = st.json();
  assert.equal(disk[progressKey(C)].scrollFrac, 0.5, "另一窗口写入的 C 保留");
  assert.equal(disk[keyB].page, 9);
  assert.equal(disk[keyA].headingId, "h-小结");
});

test("超过 120 条按 at 裁剪旧条，但永不裁剪尚未落盘的待写项", () => {
  const seed = {};
  for (let i = 0; i < MAX_ENTRIES; i++) {
    seed[`d:\\bulk\\f${i}.md`] = { scrollFrac: 0.1, at: 1000 + i };
  }
  const st = makeStorage({ [PROGRESS_KEY]: JSON.stringify(seed) });
  const store = createProgressStore(() => st);
  const NEW = "D:\\学习\\算法\\新文档.md";

  // 先写失败，让 NEW（at 故意很旧）留在待写层
  store.get(NEW);
  st.faults.set = Infinity;
  const r = store.patch(NEW, { scrollFrac: 0.3, headingId: "h-new", at: 1 });
  assert.equal(r.saved, false);
  assert.equal(store.status().dirty, true);

  // 恢复后重试：121 条 → 裁剪到 120，最旧的 f0（at=1000）被裁，待写的 NEW 必须保留
  st.faults.set = 0;
  assert.equal(store.retry(), true);
  const disk = st.json();
  const keys = Object.keys(disk);
  assert.equal(keys.length, MAX_ENTRIES);
  assert.equal(disk[progressKey(NEW)].headingId, "h-new", "待写项不能被裁剪掉");
  assert.equal(disk["d:\\bulk\\f0.md"], undefined, "最旧的旧条目被裁");
  assert.equal(disk[`d:\\bulk\\f${MAX_ENTRIES - 1}.md`].at, 1000 + MAX_ENTRIES - 1);
});

test("字段归一化与键归一化：非法字段丢弃、未知字段不保留", () => {
  const rec = normalizeProgressRecord({
    page: -3.6,
    pageFrac: 2,
    scale: 99,
    fit: "bogus",
    scrollFrac: -0.2,
    headingId: "h-小结-1",
    slide: 4.4,
    sheet: "预算",
    cell: " b42 ",
    fingerprint: "ABCDEF0123456789",
    at: 123,
    junk: { a: 1 },
  });
  assert.deepEqual(rec, {
    page: 0,
    pageFrac: 1,
    scale: 8,
    scrollFrac: 0,
    headingId: "h-小结-1",
    slide: 4,
    sheet: "预算",
    cell: "B42",
    fingerprint: "abcdef0123456789",
    at: 123,
  });
  assert.equal(normalizeProgressRecord({ cell: "42B" }), null, "非法单元格地址不保留");
  assert.equal(normalizeProgressRecord({ sheet: "   " }), null);
  assert.equal(normalizeProgressRecord({ fingerprint: "xyz" }), null);
  assert.equal(normalizeProgressRecord({ at: 5 }), null, "只有时间戳不算进度");
  assert.equal(normalizeProgressRecord([1, 2]), null);
  assert.equal(progressKey("  D:/学习/算法/图的遍历.md/ "), "d:\\学习\\算法\\图的遍历.md");

  // patch 里显式 undefined 会清掉旧字段（旧 Reader 的 headingId: undefined 行为）
  const st = seeded();
  const store = createProgressStore(() => st);
  store.patch(A, { scrollFrac: 0.3, headingId: undefined, at: 2000 });
  assert.equal(store.get(A).headingId, undefined);
  assert.equal(st.json()[keyA].headingId, undefined);
  assert.equal(st.json()[keyA].scrollFrac, 0.3);

  // patch 没带 at 时由存储补时间戳
  const r = store.patch(B, { slide: 2 });
  assert.equal(r.saved, true);
  assert.equal(typeof store.get(B).slide, "number");
  assert.equal(typeof st.json()[keyB].at, "number");
});

test("订阅通知：状态变化时通知监听者，退订后不再通知", () => {
  const st = seeded();
  const store = createProgressStore(() => st);
  let hits = 0;
  const off = store.subscribe(() => hits++);
  store.get(A);
  st.faults.set = Infinity;
  store.patch(A, { scrollFrac: 0.4, at: 10 });
  const afterFail = hits;
  assert.ok(afterFail >= 1, "进入未保存状态应通知");
  assert.equal(store.status().dirty, true);
  const snap = store.status();
  assert.equal(store.status(), snap, "未变化时 status() 返回同一快照对象");
  st.faults.set = 0;
  store.retry();
  assert.ok(hits > afterFail, "恢复保存应通知");
  const afterOk = hits;
  off();
  st.faults.set = Infinity;
  store.patch(A, { scrollFrac: 0.5, at: 11 });
  assert.equal(hits, afterOk, "退订后不再通知");
});

test("默认实例导出（Reader/App 直接使用的名字）可用", () => {
  const st = makeStorage({
    [PROGRESS_KEY]: JSON.stringify({ [keyB]: { page: 7, at: 900 } }),
  });
  globalThis.localStorage = st;

  assert.equal(loadProgress(B).page, 7);
  assert.equal(getProgress(A), null);
  const r = saveProgress(A, { scrollFrac: 0.5, headingId: "h-小结-1", at: 2000 });
  assert.equal(r.saved, true);
  assert.equal(getProgressStatus().dirty, false);
  assert.equal(st.json()[keyA].headingId, "h-小结-1");
  assert.equal(st.json()[keyB].page, 7);

  let notified = 0;
  const off = subscribeProgress(() => notified++);
  st.faults.set = Infinity;
  patchProgress(A, { scrollFrac: 0.6, headingId: "h-小结-1", at: 3000 });
  assert.equal(getProgressStatus().dirty, true);
  assert.equal(getProgress(A).scrollFrac, 0.6);
  assert.ok(notified >= 1);
  st.faults.set = 0;
  assert.equal(retryProgress(), true);
  assert.equal(getProgressStatus().dirty, false);
  off();

  assert.equal(removeProgress(A).saved, true);
  assert.equal(getProgress(A), null);
  assert.equal(getProgress(B).page, 7);

  // 损坏 + 修复走默认实例
  st.mem.set(PROGRESS_KEY, "{broken");
  // 默认实例已经加载过，直接篡改存储不会重新检测；模拟重启后的新进程用新实例覆盖该路径
  const fresh = createProgressStore(() => st);
  fresh.get(A);
  assert.equal(fresh.status().corrupt, true);
  assert.equal(fresh.repairCorrupt().ok, true);
  assert.equal(st.raw(CORRUPT_BACKUP_KEY), "{broken");
  assert.equal(progressStore.status().corrupt, false, "默认实例未被污染");
  assert.equal(getCorruptProgress(), null);
  assert.equal(repairCorruptProgress().ok, false, "默认实例无损时修复返回 false 并说明");
});

test("存储不可用（无 localStorage）：不抛错，标记 unavailable 与未保存", () => {
  const store = createProgressStore(() => null);
  assert.equal(store.get(A), null);
  assert.equal(store.status().reason, "unavailable");
  assert.equal(store.status().dirty, false);
  const r = store.patch(A, { page: 3, at: 1 });
  assert.equal(r.saved, false);
  assert.equal(store.get(A).page, 3, "会话仍保留位置");
  assert.equal(store.status().dirty, true);
  assert.equal(store.status().reason, "unavailable");
  assert.match(store.status().message ?? "", /本地存储不可用/);
  assert.equal(store.retry(), false);
});