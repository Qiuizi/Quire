// Baseline (HEAD 9996b2c) negative control for batch-3: same semantics expected to FAIL on old source.
import test from "node:test";
import assert from "node:assert/strict";
import * as thumbs from "../evidence/batch3/old-src/thumbnails.ts";
import * as storeMod from "../evidence/batch3/old-src/store.ts";

const mem = new Map();
let failWrites = false;
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => {
    if (failWrites) throw new Error("QuotaExceededError: simulated write failure");
    mem.set(k, String(v));
  },
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};
const b64 = (n) => "data:image/jpeg;base64," + Buffer.alloc(n, 7).toString("base64");

test("OLD thumbnails: clearThumbs then late registerImageThumb must NOT write back", () => {
  thumbs.clearThumbs();
  thumbs.clearThumbs();
  const ok = thumbs.registerImageThumb("D:\\x\\a.pdf", 101, b64(64));
  assert.equal(ok, false, "old code allows late write-back after clearThumbs");
  assert.equal(thumbs.peekThumb("D:\\x\\a.pdf"), null);
});

test("OLD store: write failure marks dirty, reload preserves session data", () => {
  mem.clear(); failWrites = false;
  const s = storeMod.createStore("quire.old.t1", (raw) => ({ n: Number(raw?.n) || 0 }), () => ({ n: 0 }));
  s.set({ n: 1 });
  failWrites = true;
  s.set({ n: 5 });
  assert.equal(s.status?.().dirty, true, "old store has no dirty status");
  assert.deepEqual(s.get(), { n: 5 });
  s.reload();
  assert.deepEqual(s.get(), { n: 5 }, "old store reload reverts to disk");
});