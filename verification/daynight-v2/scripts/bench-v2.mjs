// Batch-3 corrected benchmark for real Quire exe (old vs new, alternating rounds + new-only stress).
// Fixes: monotonic clock, ONE t0, each event recorded once, timeouts explicit (null + timedOut, never -1ms),
// separate zoom-readout update vs correct-target-page non-stale bitmap visible, real ISO timestamps + WS/Private curve,
// 20x tab-close/reopen + home roundtrip on new only checking renderer/bitmap/objectURL behavior.
// Usage: node verification/daynight-v2/scripts/bench-v2.mjs --old <old.exe> --new <new.exe> --out <dir> [--rounds 5]
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect, sleep, waitNoQuire } from "../../daynight-v1/scripts/lib.mjs";
import { assertNoOtherQuire, memSample, stopProfile, benchPdf, samplesDir, parseArgs, ensureDirs, writeJson } from "./harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const args = parseArgs();
const oldExe = path.resolve(args.old || path.join(repoRoot, "builds", "0.2.0-daynight-local1", "quire.exe"));
const newExe = path.resolve(args.new || path.join(repoRoot, "builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.output || args.out || path.join(repoRoot, "verification", "daynight-v2", "evidence", "batch3", "perf"));
const rounds = Number(args.rounds || 5);
const pdf = path.resolve(args.pdf || benchPdf);
const txtSample = path.join(samplesDir, "utf-8.txt");
ensureDirs(outDir);
const log = (...a) => console.log(...a);
const hr = () => Number(process.hrtime.bigint()) / 1e6; // monotonic ms
const iso = () => new Date().toISOString();

async function freePort() {
  const s = net.createServer();
  await new Promise((res, rej) => { s.once("error", rej); s.listen(0, "127.0.0.1", res); });
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
async function poll(exprFn, timeoutMs, check = async () => true) {
  const start = hr();
  while (hr() - start < timeoutMs) {
    try {
      const v = await exprFn();
      if (v && (await check(v))) return { ok: true, ms: +(hr() - start).toFixed(1), value: v };
    } catch { /* navigation/render in progress */ }
    await sleep(12);
  }
  return { ok: false, ms: null, value: null, timedOut: true, timeoutMs };
}

const SHEETS = ".pdf-sheet"; // both baseline and new render one .pdf-sheet per page inside .pdf-page; union selector would double-count nested nodes
const sheetExpr = (idx, requireVisible = false, requireDecoded = true) => `(() => {
  const r = document.querySelector('.reader.is-active') || document.querySelector('.reader');
  if (!r) return null;
  const sheets = [...r.querySelectorAll(${JSON.stringify(SHEETS)})];
  const s = sheets[${idx}]; if (!s) return null;
  const img = s.querySelector('img');
  const complete = !!(img && img.complete && img.naturalWidth > 0 && !img.classList.contains('pdf-stale'));
  const content = r.querySelector('.content'); const cr = content?.getBoundingClientRect(); const b = s.getBoundingClientRect();
  let vis = 1;
  if (cr && b.width > 0 && b.height > 0) { const iw = Math.max(0, Math.min(b.right, cr.right) - Math.max(b.left, cr.left)); const ih = Math.max(0, Math.min(b.bottom, cr.bottom) - Math.max(b.top, cr.top)); vis = (iw * ih) / (b.width * b.height); }
  const topPage = (() => { let best = null, bestVis = 0; sheets.forEach((el, i) => { const bb = el.getBoundingClientRect(); if (!cr) return; const iw = Math.max(0, Math.min(bb.right, cr.right) - Math.max(bb.left, cr.left)); const ih = Math.max(0, Math.min(bb.bottom, cr.bottom) - Math.max(bb.top, cr.top)); const v = (iw * ih) / Math.max(1, bb.width * bb.height); if (v > bestVis) { bestVis = v; best = i + 1; } }); return best; })();
  return { count: sheets.length, pageIndex: ${idx} + 1, complete, vis: +vis.toFixed(3), topPage, zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null, crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g, ' ').trim() };
})()`;

async function launchMeasured(exe, profile, port, files) {
  const t0 = hr(); const wall0 = iso();
  const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` };
  const proc = spawn(exe, files, { cwd: outDir, env, stdio: "ignore", windowsHide: true });
  const rec = { pid: proc.pid, exe, profile, port, files, startedAt: wall0 };
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "quire.pid"), JSON.stringify(rec, null, 2));
  let c = null;
  try {
    c = await connect(port, { timeoutMs: 25000 });
    const connectMs = +(hr() - t0).toFixed(1);
    const ev = (s) => c.evaluate(s);
    const dom = await poll(async () => (await ev(`document.querySelectorAll(${JSON.stringify(SHEETS)}).length`)) === 200, 20000);
    const domReadyMs = dom.ok ? +(hr() - t0).toFixed(1) : null;
    const bmp = await poll(async () => {
      const v = await ev(`(() => { const s=document.querySelector(${JSON.stringify(SHEETS)}); const i=s?.querySelector('img'); return !!(i && i.complete && i.naturalWidth>0 && !i.classList.contains('pdf-stale')); })()`);
      return v === true;
    }, 30000);
    const firstBitmapMs = bmp.ok ? +(hr() - t0).toFixed(1) : null;
    return { c, rec, t0, wall0, connectMs, domReady: { ...dom, ms: domReadyMs }, firstBitmap: { ...bmp, ms: firstBitmapMs } };
  } catch (e) {
    try { c?.close(); } catch {}
    stopProfile(profile, exe);
    throw e;
  }
}
async function closeMeasured(m, exe, profile, port) {
  try { m?.c?.close(); } catch {}
  stopProfile(profile, exe);
  try { await waitNoQuire(port, { timeoutMs: 6000 }); } catch {}
}

function evJS(c, s) { return c.evaluate(s); }
async function memSafe(profile, pid, label, curve) {
  try { const s = memSample(profile, pid); s.label = label; s.iso = s.ts || iso(); curve.push(s); return s; } catch (e) { const s = { label, iso: iso(), error: String(e).slice(0, 160) }; curve.push(s); return s; }
}

async function commonRound(exe, label, round, profile, port, orderPos) {
  const r = { label, round, orderPos, exe, profile, port, startedAt: iso(), events: {}, zoom: {}, jump: {}, pages: {}, memoryCurve: [], errors: [] };
  let m = null;
  try {
    m = await launchMeasured(exe, profile, port, [pdf]);
    const { c, rec, t0 } = m;
    const ev = (s) => evJS(c, s);
    r.pid = rec.pid;
    r.coldStart = { wallStart: m.wall0, connectMs: m.connectMs, domReady: m.domReady, firstBitmap: m.firstBitmap, domReadyMs: m.domReady.ms, firstBitmapMs: m.firstBitmap.ms };
    const info = JSON.parse(await ev(`JSON.stringify((() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); return { innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme || null, sheets: document.querySelectorAll('${SHEETS}').length, zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null, tabs: r.querySelectorAll('.tb-tab').length, tabNames: [...r.querySelectorAll('.tb-tab .tb-tab-name')].map(x=>x.textContent) }; })())`));
    r.env = info;
    await sleep(500);
    await memSafe(profile, rec.pid, "initial", r.memoryCurve);
    r.events.initialDoneAt = iso();

    // Common operation 1: one zoom on page 1 (both versions must remain on page 1 with same actual zoom, e.g. +10%).
    const zBefore = await ev(`(document.querySelector('.reader.is-active')?.querySelector('.zoom-pct') || document.querySelector('.zoom-pct'))?.textContent.trim() || ''`);
    const zt = hr();
    const clicked = await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const b=[...r.querySelectorAll('button')].find(x => /放大/.test((x.getAttribute('aria-label')||'') + (x.getAttribute('title')||'')) && x.offsetParent!==null); if(!b) return false; b.click(); return true; })()`);
    let zoomReadout = { ok: false, ms: null, timedOut: true, timeoutMs: 8000 };
    if (clicked && zBefore) zoomReadout = await poll(async () => { const t = await ev(`(document.querySelector('.reader.is-active')?.querySelector('.zoom-pct') || document.querySelector('.zoom-pct'))?.textContent.trim() || ''`); return t && t !== zBefore ? t : false; }, 8000);
    const targetAfterZoom = await poll(async () => { const v = JSON.parse(await ev(`JSON.stringify(${sheetExpr(0, true, true)})`)); return v && v.complete && v.topPage === 1 && v.vis >= 0.5 ? v : false; }, 12000);
    await sleep(200);
    const zoomAfter = await ev(`(document.querySelector('.reader.is-active')?.querySelector('.zoom-pct') || document.querySelector('.zoom-pct'))?.textContent.trim() || null`);
    r.zoom = { before: zBefore, after: zoomAfter, readoutUpdate: { ok: zoomReadout.ok, ms: zoomReadout.ms, timedOut: zoomReadout.timedOut || false }, targetPage1CorrectBitmapVisible: { ok: targetAfterZoom.ok, ms: targetAfterZoom.ms, timedOut: targetAfterZoom.timedOut || false, value: targetAfterZoom.value } };
    await memSafe(profile, rec.pid, "afterZoom", r.memoryCurve);

    // Common operation 2: 10 sequential page turns (page 2..11), wait decoded + visible for each.
    const turnMs = [];
    for (let i = 1; i <= 10; i++) {
      const st = hr();
      await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const sheets=[...r.querySelectorAll('${SHEETS}')]; const pg=sheets[${i}]; if(!content||!pg) return false; content.scrollTop = pg.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 8; return true; })()`);
      const ok = await poll(async () => { const v = JSON.parse(await ev(`JSON.stringify(${sheetExpr(i, true, true)})`)); return v && v.complete && v.vis > 0.5 && v.topPage === i + 1 ? v : false; }, 15000);
      turnMs.push(ok.ok ? +(hr() - st).toFixed(1) : { ms: null, timedOut: true });
      await sleep(40);
    }
    r.pages.turnMs = turnMs;
    r.pages.turnTimedOut = turnMs.filter((x) => typeof x !== "number").length;
    await memSafe(profile, rec.pid, "afterTurns", r.memoryCurve);

    // Common operation 3: jump to page 100 via sidebar page list item 100; wait page 100 decoded & visible.
    const jt = hr();
    await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const items=[...r.querySelectorAll('.side-item, .side-page')]; if(items[99]) { items[99].click(); return true; } return false; })()`);
    const jumpOk = await poll(async () => { const v = JSON.parse(await ev(`JSON.stringify(${sheetExpr(99, true, true)})`)); return v && v.complete && v.topPage === 100 && v.vis >= 0.5 ? v : false; }, 20000);
    await sleep(250);
    const finalState = JSON.parse(await ev(`JSON.stringify((() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); return { zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null, crumb: (r.querySelector('.doc-crumb')?.innerText||'').replace(/\\s+/g,' ').trim(), tabs: r.querySelectorAll('.tb-tab').length, theme: document.documentElement.dataset.theme || null }; })())`));
    r.jump = { page: 100, ok: jumpOk.ok, ms: jumpOk.ok ? +(hr() - jt).toFixed(1) : null, timedOut: jumpOk.timedOut || false, value: jumpOk.value, finalState };
    await memSafe(profile, rec.pid, "afterJump100", r.memoryCurve);
    r.finishedAt = iso();
  } catch (e) {
    r.errors.push(String(e?.stack || e).slice(0, 600));
  } finally {
    await closeMeasured(m, exe, profile, port);
  }
  return r;
}

async function stressNew(exe, outDir) {
  const profile = path.join(outDir, "profiles", "stress-new");
  const port = await freePort();
  const r = { label: "new-stress", exe, profile, port, startedAt: iso(), zoomAt100: {}, themeSwitch: {}, tabSwitch: {}, cycles: { count: 20, loop: [], memoryCurve: [], domSamples: [] }, errors: [] };
  let m = null;
  try {
    m = await launchMeasured(exe, profile, port, [pdf]);
    const { c, rec, t0 } = m;
    const ev = (s) => evJS(c, s);
    r.pid = rec.pid;
    r.env = JSON.parse(await ev(`JSON.stringify({ innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme || null, sheets: document.querySelectorAll('${SHEETS}').length })`));
    await sleep(500);
    await memSafe(profile, rec.pid, "stressStart", r.cycles.memoryCurve);

    // Instrument object URLs from this point onward (counts created/revoked inside stress cycles & tab switches).
    await ev(`(() => { if (window.__objUrlPatched) return true; window.__objUrlPatched = true; window.__objUrl = { created: 0, revoked: 0 }; const oc = URL.createObjectURL.bind(URL); const or = URL.revokeObjectURL.bind(URL); URL.createObjectURL = function(b){ window.__objUrl.created++; return oc(b); }; URL.revokeObjectURL = function(u){ window.__objUrl.revoked++; return or(u); }; return true; })()`);

    // ---- Stress A: jump to page 100 via Ctrl+G page input, then zoom; measure readout vs correct page 100 non-stale bitmap ----
    await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const items=[...r.querySelectorAll('.side-item, .side-page')]; if(items[99]) items[99].click(); return true; })()`);
    const preJump = await poll(async () => { const v = JSON.parse(await ev(`JSON.stringify(${sheetExpr(99, true, true)})`)); return v && v.complete && v.topPage === 100 ? v : false; }, 15000);
    await sleep(250);
    const zBefore = await ev(`(document.querySelector('.reader.is-active')?.querySelector('.zoom-pct') || document.querySelector('.zoom-pct'))?.textContent.trim() || ''`);
    const zt = hr();
    await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const b=[...r.querySelectorAll('button')].find(x => /放大/.test((x.getAttribute('aria-label')||'') + (x.getAttribute('title')||'')) && x.offsetParent!==null); if(b) b.click(); return !!b; })()`);
    const readout = await poll(async () => { const t = await ev(`(document.querySelector('.reader.is-active')?.querySelector('.zoom-pct') || document.querySelector('.zoom-pct'))?.textContent.trim() || ''`); return t && t !== zBefore ? t : false; }, 8000);
    const readoutMs = readout.ok ? +(hr() - zt).toFixed(1) : null;
    const target100 = await poll(async () => { const v = JSON.parse(await ev(`JSON.stringify(${sheetExpr(99, true, true)})`)); return v && v.complete && v.topPage === 100 && v.vis >= 0.5 ? v : false; }, 12000);
    const targetMs = target100.ok ? +(hr() - zt).toFixed(1) : null;
    await sleep(250);
    const afterZoom = JSON.parse(await ev(`JSON.stringify((() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const sheets=[...r.querySelectorAll('${SHEETS}')]; const st = sheets[99]; const img = st?.querySelector('img'); return { zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null, crumb: (r.querySelector('.doc-crumb')?.innerText||'').replace(/\\s+/g,' ').trim(), target100Complete: !!(img && img.complete && img.naturalWidth>0 && !img.classList.contains('pdf-stale')), target100Stale: !!st?.querySelector('img.pdf-stale'), loadedBitmaps: sheets.filter(s => { const i=s.querySelector('img'); return !!(i && i.complete && i.naturalWidth>0); }).length, staleBitmaps: sheets.filter(s => !!s.querySelector('img.pdf-stale')).length }; })())`));
    r.zoomAt100 = { preJump: { ok: preJump.ok, ms: preJump.ms, timedOut: preJump.timedOut || false }, before: zBefore, readout: { ok: readout.ok, ms: readoutMs, timedOut: readout.timedOut || false, value: readout.value }, targetPage100CorrectNonStaleVisible: { ok: target100.ok, ms: targetMs, timedOut: target100.timedOut || false, value: target100.value }, after: afterZoom };
    await memSafe(profile, rec.pid, "afterStressZoom100", r.cycles.memoryCurve);

    // reset zoom back to 100% via Ctrl+0? keep simple: use fit-width? no; proceed.
    // ---- Stress B: theme switch (no fixed wait; timer ends at dataset.theme change) ----
    const themeBefore = await ev(`document.documentElement.dataset.theme || null`);
    const tt = hr();
    await ev(`document.querySelector('.reader.is-active [data-testid=more-toggle]')?.click()`);
    const menuOpen = await poll(async () => await ev(`!!document.querySelector('.reader.is-active [data-testid=theme-toggle]')`), 3000);
    await ev(`document.querySelector('.reader.is-active [data-testid=theme-toggle]')?.click()`);
    const themeChanged = await poll(async () => { const t = await ev(`document.documentElement.dataset.theme || null`); return t && t !== themeBefore ? t : false; }, 5000);
    r.themeSwitch = { before: themeBefore, after: themeChanged.value, ms: themeChanged.ok ? +(hr() - tt).toFixed(1) : null, timedOut: themeChanged.timedOut || false, menuOpenMs: menuOpen.ms };
    await ev(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
    await sleep(200);

    // ---- Stress C: second tab + 2 tab-switch roundtrips ----
    const spawnFile = (file) => { const child = spawn(exe, [file], { stdio: "ignore", cwd: outDir, env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` } }); child.unref(); };
    const activeDocIs = (src) => `(() => { const n=document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent || ''; return new RegExp(${JSON.stringify(src)}).test(n); })()`;
    spawnFile(txtSample);
    const openTxt = await poll(async () => await ev(activeDocIs("utf-8\\.txt")), 15000);
    await sleep(300);
    const toBench = [], toTxt = [];
    for (let i = 0; i < 2; i++) {
      let st = hr();
      await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => /bench-200\\.pdf/.test(x.textContent||'')); b?.click(); return !!b; })()`);
      const o1 = await poll(async () => await ev(activeDocIs("bench-200\\.pdf")), 12000);
      toBench.push(o1.ok ? +(hr() - st).toFixed(1) : null);
      st = hr();
      await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => /utf-8\\.txt/.test(x.textContent||'')); b?.click(); return !!b; })()`);
      const o2 = await poll(async () => await ev(activeDocIs("utf-8\\.txt")), 12000);
      toTxt.push(o2.ok ? +(hr() - st).toFixed(1) : null);
    }
    // end on PDF tab for cycle start
    await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => /bench-200\\.pdf/.test(x.textContent||'')); b?.click(); return !!b; })()`);
    await poll(async () => await ev(activeDocIs("bench-200\\.pdf")), 12000);
    r.tabSwitch = { openTxtMs: openTxt.ok ? openTxt.ms : null, toBenchMs: toBench, toTxtMs: toTxt, tabs: await ev(`document.querySelectorAll('.reader.is-active .tb-tab').length`) };
    await sleep(300);

    const domSnap = () => ev(`JSON.stringify((() => { const r=document.querySelector('.reader.is-active'); const sheets=r?[...r.querySelectorAll('${SHEETS}')]:[]; const imgs=r?[...r.querySelectorAll('${SHEETS} img')]:[]; return { sheets: sheets.length, imgs: imgs.length, imgLoaded: imgs.filter(i=>i.complete&&i.naturalWidth>0).length, imgBlob: imgs.filter(i=>/^blob:/.test(i.currentSrc||i.src||'')).length, stale: r?r.querySelectorAll('${SHEETS} img.pdf-stale').length:0, objCreated: window.__objUrl?.created ?? null, objRevoked: window.__objUrl?.revoked ?? null, tabs: r ? r.querySelectorAll('.tb-tab').length : 0, tabNames: r ? [...r.querySelectorAll('.tb-tab .tb-tab-name')].map(x=>x.textContent) : [], jsHeapUsed: performance.memory ? performance.memory.usedJSHeapSize : null, jsHeapTotal: performance.memory ? performance.memory.totalJSHeapSize : null }; })())`);
    r.cycles.domSamples.push({ at: 0, iso: iso(), ...JSON.parse(await domSnap()) });

    // ---- Stress D: 20 cycles: close txt tab -> home -> click PDF card -> reopen txt -> switch back to PDF ----
    const cycleTimes = [];
    for (let i = 0; i < 20; i++) {
      const st = hr(); const one = { i: i + 1 };
      try {
        // close txt tab
        if (!(await ev(`!![...document.querySelectorAll('.reader.is-active .tb-tab')].find(x => /utf-8\\.txt/.test(x.textContent||''))`))) spawnFile(txtSample);
        const ensureTxt = await poll(async () => await ev(`!![...document.querySelectorAll('.reader.is-active .tb-tab')].find(x => /utf-8\\.txt/.test(x.textContent||''))`), 10000);
        if (!ensureTxt.ok) { spawnFile(txtSample); await poll(async () => await ev(`!![...document.querySelectorAll('.reader.is-active .tb-tab')].find(x => /utf-8\\.txt/.test(x.textContent||''))`), 15000); }
        const closed = await ev(`(() => { const r=document.querySelector('.reader.is-active'); const x=r?[...r.querySelectorAll('.tb-tab-x')].find(b => /utf-8\\.txt/.test(b.getAttribute('aria-label')||'')):null; if(!x) return false; x.click(); return true; })()`);
        one.closed = closed;
        await poll(async () => (await ev(`document.querySelectorAll('.reader.is-active .tb-tab').length`)) === 1, 8000);
        // go home via side brand (ensure reader active)
        const brand = await ev(`(() => { const b=document.querySelector('.reader.is-active .side-brand'); if(b) { b.click(); return true; } return false; })()`);
        if (brand) await poll(async () => await ev(`!!document.querySelector('.home')`), 8000); else if (!(await ev(`!!document.querySelector('.home')`))) { await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='返回首页'); b?.click(); return !!b; })()`); await poll(async () => await ev(`!!document.querySelector('.home')`), 8000); }
        await sleep(120);
        // open PDF from home card (preview)
        const card = await ev(`(() => { const c=[...document.querySelectorAll('.continue-card')].find(x => /bench-200/.test(x.innerText||'')); const el=c?.querySelector('.cc-preview')||c; if(el) { el.click(); return true; } return false; })()`);
        if (!card) { // fallback: click tab if still there
          await ev(`(() => { const b=[...document.querySelectorAll('.tb-tab-main')].find(x=>/bench-200/.test(x.textContent||'')); b?.click(); return !!b; })()`);
        }
        await poll(async () => await ev(activeDocIs("bench-200\\.pdf")), 10000);
        // reopen txt as new tab
        spawnFile(txtSample);
        await poll(async () => await ev(activeDocIs("utf-8\\.txt")), 12000);
        // switch back to PDF
        await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => /bench-200\\.pdf/.test(x.textContent||'')); b?.click(); return !!b; })()`);
        await poll(async () => await ev(activeDocIs("bench-200\\.pdf")), 10000);
        one.done = true;
      } catch (e) { one.error = String(e).slice(0, 200); }
      one.ms = +(hr() - st).toFixed(1);
      one.tabs = await ev(`document.querySelectorAll('.reader.is-active .tb-tab').length`).catch(() => null);
      await sleep(150);
      cycleTimes.push(one.ms);
      if ((i + 1) % 5 === 0 || i === 19) {
        await memSafe(profile, rec.pid, `cycle${i + 1}`, r.cycles.memoryCurve);
        r.cycles.domSamples.push({ at: i + 1, iso: iso(), ...JSON.parse(await domSnap()) });
      }
      if (i < 20) r.cycles.loop.push(one);
    }
    r.cycles.cycleMs = cycleTimes;
    r.cycles.doneCount = r.cycles.loop.filter((x) => x.done).length;
    await sleep(1500);
    await memSafe(profile, rec.pid, "cycleEndSettle", r.cycles.memoryCurve);
    r.cycles.domSamples.push({ at: "settle", iso: iso(), ...JSON.parse(await domSnap()) });
    r.finishedAt = iso();
  } catch (e) { r.errors.push(String(e?.stack || e).slice(0, 800)); }
  finally { await closeMeasured(m, exe, profile, port); }
  return r;
}

function median(arr) { const a = arr.filter((x) => typeof x === "number").sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(1); }
function memGrowth(curve) {
  const pts = curve.filter((x) => typeof x.wsMiB === "number");
  if (pts.length < 2) return null;
  const first = pts[Math.max(0, pts.length - 3)] || pts[0]; const last = pts[pts.length - 1];
  const pct = (a, b) => (a > 0 ? +(((b - a) / a) * 100).toFixed(1) : null);
  return { from: first.label, to: last.label, wsFrom: first.wsMiB, wsTo: last.wsMiB, wsPct: pct(first.wsMiB, last.wsMiB), privateFrom: first.privateMiB, privateTo: last.privateMiB, privatePct: pct(first.privateMiB, last.privateMiB) };
}

const result = { startedAt: iso(), endedAt: null, machine: { platform: process.platform, node: process.version }, oldExe, newExe, pdf, roundCount: rounds, oldRounds: [], newRounds: [], commonOrder: [], commonSummary: {}, stress: null, stressSummary: {} };
try {
  assertNoOtherQuire();
  const pairRuns = [];
  for (let r = 1; r <= rounds; r++) {
    const order = r % 2 === 1 ? ["old", "new"] : ["new", "old"]; // alternating, counterbalanced across pairs
    for (let p = 0; p < order.length; p++) {
      const which = order[p];
      const exe = which === "old" ? oldExe : newExe;
      const profile = path.join(outDir, "profiles", `bench-${which}-r${r}`);
      const port = await freePort();
      await sleep(350);
      const res = await commonRound(exe, which, r, profile, port, p);
      res.order = order;
      if (which === "old") result.oldRounds.push(res); else result.newRounds.push(res);
      result.commonOrder.push({ round: r, which, orderPos: p });
      log(`COMMON r${r} ${which}`, JSON.stringify({ cold: { connectMs: res.coldStart?.connectMs, domReadyMs: res.coldStart?.domReadyMs, firstBitmapMs: res.coldStart?.firstBitmapMs }, zoom: res.zoom?.readoutUpdate, target: res.zoom?.targetPage1CorrectBitmapVisible, jumpOk: res.jump?.ok, jumpMs: res.jump?.ms, errors: res.errors }));
      await sleep(400);
    }
  }
  const sumSide = (arr) => ({
    rounds: arr.length,
    domReadyMs: arr.map((x) => x.coldStart?.domReadyMs ?? null),
    firstBitmapMs: arr.map((x) => x.coldStart?.firstBitmapMs ?? null),
    connectMs: arr.map((x) => x.coldStart?.connectMs ?? null),
    zoomReadoutMs: arr.map((x) => x.zoom?.readoutUpdate?.ms ?? null),
    zoomReadoutOk: arr.map((x) => !!x.zoom?.readoutUpdate?.ok),
    zoomTargetPage1Ms: arr.map((x) => x.zoom?.targetPage1CorrectBitmapVisible?.ms ?? null),
    turnMs: arr.map((x) => x.pages?.turnMs || []),
    jump100Ms: arr.map((x) => x.jump?.ms ?? null),
    jump100Ok: arr.map((x) => !!x.jump?.ok),
    finalEnv: arr.map((x) => ({ zoom: x.jump?.finalState?.zoom, crumb: x.jump?.finalState?.crumb, tabs: x.jump?.finalState?.tabs, theme: x.env?.theme, dpr: x.env?.dpr, innerW: x.env?.innerW, innerH: x.env?.innerH })),
    errorRounds: arr.filter((x) => x.errors?.length).length,
  });
  result.commonSummary = {
    old: { ...sumSide(result.oldRounds), medians: { connectMs: median(result.oldRounds.map((x) => x.coldStart?.connectMs)), domReadyMs: median(result.oldRounds.map((x) => x.coldStart?.domReadyMs)), firstBitmapMs: median(result.oldRounds.map((x) => x.coldStart?.firstBitmapMs)), zoomReadoutMs: median(result.oldRounds.map((x) => x.zoom?.readoutUpdate?.ms)), zoomTargetPage1Ms: median(result.oldRounds.map((x) => x.zoom?.targetPage1CorrectBitmapVisible?.ms)), jump100Ms: median(result.oldRounds.map((x) => x.jump?.ms)) } },
    new: { ...sumSide(result.newRounds), medians: { connectMs: median(result.newRounds.map((x) => x.coldStart?.connectMs)), domReadyMs: median(result.newRounds.map((x) => x.coldStart?.domReadyMs)), firstBitmapMs: median(result.newRounds.map((x) => x.coldStart?.firstBitmapMs)), zoomReadoutMs: median(result.newRounds.map((x) => x.zoom?.readoutUpdate?.ms)), zoomTargetPage1Ms: median(result.newRounds.map((x) => x.zoom?.targetPage1CorrectBitmapVisible?.ms)), jump100Ms: median(result.newRounds.map((x) => x.jump?.ms)) } },
  };
  log("COMMON_SUMMARY", JSON.stringify(result.commonSummary));

  // New-only stress after all common rounds
  await sleep(500);
  const stress = await stressNew(newExe, outDir);
  result.stress = stress;
  const memC = stress.cycles.memoryCurve.filter((x) => typeof x.wsMiB === "number");
  const d0 = stress.cycles.domSamples[0], dLast = stress.cycles.domSamples[stress.cycles.domSamples.length - 1];
  result.stressSummary = {
    zoomAt100: stress.zoomAt100,
    themeSwitchMs: stress.themeSwitch?.ms,
    tabSwitch: stress.tabSwitch,
    cyclesDone: stress.cycles.doneCount,
    cycleMsMedian: median(stress.cycles.cycleMs),
    memoryCurve: stress.cycles.memoryCurve,
    memoryGrowthLate: memGrowth(stress.cycles.memoryCurve),
    domFirst: d0,
    domLast: dLast,
    errors: stress.errors,
  };
  log("STRESS_SUMMARY", JSON.stringify({ zoom: stress.zoomAt100?.readout, target: stress.zoomAt100?.targetPage100CorrectNonStaleVisible, after: stress.zoomAt100?.after, themeMs: stress.themeSwitch?.ms, tabs: stress.tabSwitch, cyclesDone: stress.cycles.doneCount, cycleMedian: median(stress.cycles.cycleMs), memGrowth: result.stressSummary.memoryGrowthLate, domFirst: d0, domLast: dLast, errors: stress.errors }));
} catch (e) {
  result.fatalError = String(e?.stack || e);
  log("FATAL", result.fatalError);
}
result.endedAt = iso();
writeJson(path.join(outDir, "bench-v2-result.json"), result);
log("BENCH_V2_DONE", path.join(outDir, "bench-v2-result.json"));
process.exit(0);