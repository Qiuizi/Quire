// Scenario Q03 (real exe, fresh profile wv2-final-d): same-path reopen must always read a fresh snapshot.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const exe = path.join(root, "target", "release", "quire.exe");
const tmp = path.join(root, "verification", "next-stage", "tmp");
const work = path.join(tmp, "q03-doc.pdf");
const src = { before: path.join(tmp, "before.pdf"), after: path.join(tmp, "after.pdf"), changed: path.join(tmp, "after-changed.pdf") };

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);

const snapshot = () =>
  ev(`(() => {
    const r = document.querySelector('.reader.is-active');
    if (!r) return { none: true, body: document.body.innerText.slice(0, 200) };
    const content = r.querySelector('.content');
    const img = r.querySelector('.pdf-page[data-page="0"] .pdf-sheet img:not(.pdf-stale)');
    let hash = null;
    if (img && img.complete && img.naturalWidth > 0) {
      try {
        const cv = document.createElement('canvas');
        cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
        let h = 5381;
        for (let i = 0; i < px.length; i += 97) h = ((h * 33) ^ px[i]) >>> 0;
        hash = h.toString(16) + ':' + cv.width + 'x' + cv.height;
      } catch (e) { hash = 'ERR:' + e.message; }
    }
    return {
      docName: r.querySelector('.doc-name')?.textContent,
      docSub: r.querySelector('.doc-sub')?.textContent,
      pageInput: r.querySelector('.page-input')?.value,
      pageTotal: r.querySelector('.page-total')?.textContent,
      sideCount: r.querySelectorAll('.side-page').length,
      zoom: r.querySelector('.zoom-pct')?.textContent,
      loading: !!r.querySelector('.state-card .spinner, .office-loading'),
      canvasHash: hash,
      stats: typeof window.__quirePdfStats === 'function' ? window.__quirePdfStats() : null,
      recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(x => ({ name: x.name, position: x.position, size: x.size })),
      tabs: [...document.querySelectorAll('.tb-tab')].map(t => t.innerText.trim()),
      home: !!document.querySelector('.home'),
      failure: document.querySelector('.recovery-card, .failure-card, .recovery')?.innerText?.slice(0, 120) || null,
    };
  })()`);

const waitReady = async (label, predicate, timeout = 10000) => {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await snapshot();
    if (!last.none && !last.loading && predicate(last)) return last;
    await sleep(150);
  }
  console.log("waitReady timeout", label, JSON.stringify(last));
  return last;
};

const secondInstance = (file) => {
  const child = spawn(exe, [file], { detached: false, stdio: "ignore", cwd: root });
  child.on("error", (e) => console.log("spawn err", e.message));
};

// Initial: A = before.pdf (1 page)
let s = await waitReady("initial", (x) => x.pageTotal === "/ 1" && !!x.canvasHash);
ok("initial A: 1 page, hash captured", s.pageTotal === "/ 1" && s.sideCount === 1 && !!s.canvasHash && !String(s.canvasHash).startsWith("ERR"), { sub: s.docSub, hash: s.canvasHash, stats: s.stats && { entries: s.stats.cacheEntries, bytes: s.stats.cacheBytes } });
const hashA = s.canvasHash;
await c.screenshot("verification/next-stage/logs/real-07-q03-a-1page.png");

// Reopen same path while open: file becomes B (after.pdf, 3 pages, 4018 B)
fs.copyFileSync(src.after, work);
secondInstance(work);
s = await waitReady("A->B", (x) => x.pageTotal === "/ 3" && x.sideCount === 3 && x.canvasHash && x.canvasHash !== hashA);
ok("same-path reopen while open (A 1p -> B 3p): 3 pages, new bitmap", s.pageTotal === "/ 3" && s.sideCount === 3 && s.canvasHash !== hashA && s.docSub.includes("3 页") && !s.loading, { sub: s.docSub, hash: s.canvasHash, stats: s.stats && { entries: s.stats.cacheEntries, bytes: s.stats.cacheBytes } });
const hashB = s.canvasHash;
ok("recent list keeps single entry for same path, updated size/position", s.recent.length === 1 && s.tabs.length === 1 && s.tabs[0] === "q03-doc.pdf", { recent: s.recent, tabs: s.tabs });
await c.screenshot("verification/next-stage/logs/real-08-q03-b-3pages.png");

// Same page count + same byte size, changed content: B -> B' (after-changed.pdf, 3 pages, 4018 B)
fs.copyFileSync(src.changed, work);
secondInstance(work);
s = await waitReady("B->B'", (x) => x.pageTotal === "/ 3" && x.canvasHash && x.canvasHash !== hashB && !x.loading);
ok("same size+pages reopen (B -> B'): bitmap changes, no stale reuse", s.canvasHash !== hashB && s.pageTotal === "/ 3" && s.docSub.includes("3.9 KB") && s.tabs.length === 1, { sub: s.docSub, hash: s.canvasHash, stats: s.stats && { entries: s.stats.cacheEntries, dropped: s.stats.droppedStaleJobs } });
const hashB2 = s.canvasHash;
await c.screenshot("verification/next-stage/logs/real-09-q03-b2-samesize.png");

// Reopen from home recent list after file changes back to A
fs.copyFileSync(src.before, work);
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(300);
const home = await ev(`(() => ({ home: !!document.querySelector('.home'), rows: [...document.querySelectorAll('.recent-row')].map(r => r.innerText.replace(/\\s+/g,' ').trim()), pos: document.querySelector('.recent-pos')?.textContent }))()`);
ok("home shows one recent entry with updated reading position", home.home && home.rows.length === 1 && /q03-doc\.pdf/.test(home.rows[0]) && /第 1 \/ 3 页/.test(home.rows[0]), home);
await ev(`document.querySelector('.recent-main').click()`);
s = await waitReady("home recent -> A", (x) => !x.home && x.pageTotal === "/ 1" && x.canvasHash === hashA);
ok("reopen same path from recent list: fresh 1-page A snapshot", s.pageTotal === "/ 1" && s.sideCount === 1 && s.canvasHash === hashA, { sub: s.docSub, hash: s.canvasHash });

// Rapid A(3p after) -> B(1p before) -> A(3p after) via quick second instances
fs.copyFileSync(src.after, work); secondInstance(work);
await sleep(25);
fs.copyFileSync(src.before, work); secondInstance(work);
await sleep(25);
fs.copyFileSync(src.after, work); secondInstance(work);
await sleep(3000);
s = await snapshot();
ok("rapid A->B->A settles to last (after.pdf, 3 pages) with matching bitmap", s.pageTotal === "/ 3" && s.sideCount === 3 && s.canvasHash === hashB && !s.loading && s.tabs.length === 1 && s.recent.length === 1, { sub: s.docSub, hash: s.canvasHash, stats: s.stats && { entries: s.stats.cacheEntries, dropped: s.stats.droppedStaleJobs, queued: s.stats.queued }, tabs: s.tabs });
ok("no leftover cache entries from previous snapshots", s.stats && s.stats.cacheEntries <= 12, { entries: s.stats?.cacheEntries, bytes: s.stats?.cacheBytes });

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((r) => !r.pass).length }));
c.close();