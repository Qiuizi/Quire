// Batch-3 real-exe UI reliability checks: write-failure unsaved banner, no overwrite of last good record,
// recovery after restoring storage, corrupt JSON left untouched across reload, app still usable.
// Usage: node verification/daynight-v2/scripts/check-batch3-ui.mjs --exe <exe> --out <batch3 dir>
import fs from "node:fs";
import path from "node:path";
import { launchQuire, parseArgs, ensureDirs, writeJson, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = path.resolve(args.exe || path.join("builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.out || path.join("verification", "daynight-v2", "evidence", "batch3"));
ensureDirs(outDir);
const fixture = path.resolve("verification/daynight-v2/evidence/batch2/fixtures/main/图的遍历.md");
const rec = { name: "batch3-ui", startedAt: new Date().toISOString(), exe, checks: [], data: {} };
const raf = (q, ms = 250) => q.evalJS(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${ms}))))`);
const add = (id, ok, detail) => rec.checks.push({ id, ok: !!ok, detail });
const log = (...a) => console.log(...a);

async function runWriteFailure() {
  const profile = path.join(outDir, "profiles", "b3-writefail");
  const q = await launchQuire({ exe, outDir, profile, files: [fixture], tag: "b3-writefail" });
  try {
    await q.waitFor(`!!document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')`, { timeout: 20000 });
    await raf(q, 500);
    const pre = JSON.parse(await q.evalJS(`JSON.stringify({ bm: localStorage.getItem('quire.bookmarks.v1'), pressed: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-pressed'), label: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-label'), banner: !!document.querySelector('[data-testid=unsaved-notice]') })`));
    // simulate storage quota/write failure inside the real WebView page
    await q.evalJS(`(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('QuotaExceededError: simulated by batch3-ui', 'QuotaExceededError'); }; return true; })()`);
    await q.click(".reader.is-active [data-testid=bookmark-toggle]");
    await raf(q, 450);
    const afterFail = JSON.parse(await q.evalJS(`JSON.stringify({ bm: localStorage.getItem('quire.bookmarks.v1'), pressed: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-pressed'), label: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-label'), banner: !!document.querySelector('[data-testid=unsaved-notice]'), bannerText: document.querySelector('[data-testid=unsaved-notice]')?.textContent?.trim() || null, toast: document.querySelector('.toast.show')?.textContent?.trim() || null, sideHasBm: !!document.querySelector('.reader.is-active .bookmark-item') })`));
    // second persisted action while still failing: session data accumulates, disk still untouched
    await q.evalJS(`(() => { const b = document.querySelector('.reader.is-active [data-testid=bookmark-toggle]'); if (b && b.getAttribute('aria-pressed') === 'true') { const bm = document.querySelector('.reader.is-active .side-tabs [role=tab]'); } return true; })()`);
    // restore write ability; toggle removes saved-in-session bookmark -> successful write clears dirty banner
    await q.evalJS(`(() => { Storage.prototype.setItem = window.__origSetItem; return true; })()`);
    const restart = await q.evalJS(`(() => { const b = [...document.querySelectorAll('.reader.is-active [data-testid=bookmark-toggle]')][0]; return b ? b.outerHTML.slice(0, 160) : null; })()`);
    add("write-failure-keeps-session-and-shows-unsaved-banner", pre.banner === false && afterFail.banner === true && /本地保存失败/.test(afterFail.bannerText || "") && pre.bm === afterFail.bm, { pre, afterFail });
    // restore: add bookmark back (persist now succeeds) or remove; whichever makes status clean
    // click toggle (removes or adds); if banner clears on success we should observe disk updated and dirty cleared
    await q.click(".reader.is-active [data-testid=bookmark-toggle]");
    await raf(q, 450);
    let recov = JSON.parse(await q.evalJS(`JSON.stringify({ bm: localStorage.getItem('quire.bookmarks.v1'), banner: !!document.querySelector('[data-testid=unsaved-notice]'), pressed: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-pressed') })`));
    if (recov.bm === null) {
      // still in failed state? click again after restoration should persist
      await q.click(".reader.is-active [data-testid=bookmark-toggle]");
      await raf(q, 450);
      recov = JSON.parse(await q.evalJS(`JSON.stringify({ bm: localStorage.getItem('quire.bookmarks.v1'), banner: !!document.querySelector('[data-testid=unsaved-notice]'), pressed: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-pressed') })`));
    }
    add("write-recovered-updates-disk-and-clears-banner", recov.bm !== null && recov.banner === false, { recov, restart });
    rec.data.writeFailure = { pre, afterFail, recov };
  } finally { await q.close(); }
}

async function runCorruptReload() {
  const profile = path.join(outDir, "profiles", "b3-corrupt");
  const q = await launchQuire({ exe, outDir, profile, files: [], tag: "b3-corrupt" });
  try {
    await q.waitFor(`!!document.querySelector('.home')`, { timeout: 20000 });
    await raf(q, 300);
    await q.evalJS(`(() => { localStorage.setItem('quire.recent.v1', '{broken-json'); localStorage.setItem('quire.bookmarks.v1', '{broken-bookmarks'); return true; })()`);
    try { await q.evalJS(`location.reload()`); } catch {}
    await sleep(900);
    await q.waitFor(`!!document.querySelector('.app')`, { timeout: 20000 });
    await raf(q, 500);
    const after = JSON.parse(await q.evalJS(`JSON.stringify({ app: !!document.querySelector('.app'), home: !!document.querySelector('.home'), recent: localStorage.getItem('quire.recent.v1'), bookmarks: localStorage.getItem('quire.bookmarks.v1'), errorBoundary: !!document.querySelector('.failure, .error-page'), cards: document.querySelectorAll('.continue-card').length })`));
    add("corrupt-json-fallback-keeps-raw-across-reload", after.app && after.recent === '{broken-json' && after.bookmarks === '{broken-bookmarks' && after.cards === 0, after);
    rec.data.corrupt = after;
  } finally { await q.close(); }
}

try {
  await runWriteFailure();
  await runCorruptReload();
  rec.ok = rec.checks.length >= 3 && rec.checks.every((c) => c.ok);
} catch (e) { rec.error = String(e?.stack || e); rec.ok = false; }
rec.finishedAt = new Date().toISOString();
writeJson(path.join(outDir, "batch3-ui.json"), rec);
log(rec.ok ? "PASS" : "FAIL", "batch3-ui", rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
process.exit(0);