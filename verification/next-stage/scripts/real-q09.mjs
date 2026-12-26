// Q09 long-document benchmark: same machine, same 200-page synthetic PDF, isolated fresh WebView2 profiles.
// Usage: node real-q09.mjs <old|new> <profileLeaf> <port>
// Measures launch -> DOM -> first bitmap, 10 sequential page scroll-turns, jump to page 100 via sidebar,
// zoom-in re-render, tab switch (new only; old 0.1.0 cannot open a 2nd CLI doc), and process working set.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { connect } from "./cdp.mjs";

const version = process.argv[2];
const leaf = process.argv[3];
const port = Number(process.argv[4] || 9333);
const root = process.cwd();
const exe = version === "old" ? path.join(root, "builds", "0.1.0-96231a9", "quire.exe") : path.join(root, "target", "release", "quire.exe");
const pdf = path.join(root, "verification", "next-stage", "tmp", "bench-200.pdf");
const samples = "C:\\Users\\123\\.codex\\visualizations\\2026\\12\\26\\01a2b1a6-1d4a-7981-b1fa-43b60407188e\\samples";
const txt = path.join(samples, "utf-8.txt");
const profileDir = path.join(root, "verification", "next-stage", leaf);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = {
  ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: profileDir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
};

function memSample(tag) {
  const script = `
$procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'quire.exe' -or ($_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -like '*${leaf}*') };
$q = @($procs | Where-Object { $_.Name -eq 'quire.exe' });
$w = @($procs | Where-Object { $_.Name -eq 'msedgewebview2.exe' });
[pscustomobject]@{
  quireWsMB = [math]::Round((($q | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 1);
  webviewWsMB = [math]::Round((($w | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 1);
  totalWsMB = [math]::Round((($procs | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 1);
  totalPrivateMB = [math]::Round((($procs | Measure-Object PageFileUsage -Sum).Sum)/1024, 1);
  quireCount = $q.Count; webviewCount = $w.Count;
} | ConvertTo-Json -Compress`;
  const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
  return JSON.parse(out.split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop());
}

const t0 = Date.now();
const child = spawn(exe, [pdf], { env, stdio: "ignore", cwd: root });
const c = await connect(port);
const tConnect = Date.now() - t0;
const ev = (s) => c.evaluate(s);
const waitExpr = async (expr, timeout = 20000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await ev(expr)) return Date.now() - start;
    } catch { /* navigation/render in progress */ }
    await sleep(15);
  }
  return -1;
};

const domReadyMs = Date.now() - t0 + (await waitExpr(`(document.querySelectorAll('.pdf-page') || []).length === 200`, 20000));
const firstBitmapPoll = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const pg=document.querySelectorAll('.pdf-page')[0]; const img=pg?.querySelector('img'); return !!r && !!img && img.complete && img.naturalWidth>0; })()`, 30000);
const firstBitmapMs = domReadyMs + firstBitmapPoll;

const info = await ev(`(() => { const content=(document.querySelector('.reader.is-active')||document.querySelector('.reader'))?.querySelector('.content'); const img=document.querySelectorAll('.pdf-page')[0]?.querySelector('img'); return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollH: content?.scrollHeight, clientH: content?.clientHeight, firstW: img?.naturalWidth, firstH: img?.naturalHeight, zoom: document.querySelector('.zoom-pct')?.textContent || null, pageLabel: document.querySelector('.page-input')?.value || document.querySelector('.fb-page')?.textContent?.trim() || null, pages: document.querySelectorAll('.pdf-page').length }; })()`);
const stats0 = await ev(`typeof window.__quirePdfStats === 'function' ? window.__quirePdfStats() : null`);
const memInitial = memSample("initial");

// 1) Continuous page turns: scroll the content column one page at a time (pages 2..11) and wait for that page's bitmap.
const turnMs = [];
for (let i = 1; i <= 10; i++) {
  const started = Date.now();
  await ev(`(() => { const content=(document.querySelector('.reader.is-active')||document.querySelector('.reader')).querySelector('.content'); const pg=document.querySelectorAll('.pdf-page')[${i}]; content.scrollTop = pg.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 8; return content.scrollTop; })()`);
  const ok = await waitExpr(`(() => { const pg=document.querySelectorAll('.pdf-page')[${i}]; const img=pg?.querySelector('img'); return !!img && img.complete && img.naturalWidth>0; })()`, 15000);
  turnMs.push(ok < 0 ? null : Date.now() - started);
  await sleep(40);
}
const statsAfterTurns = await ev(`typeof window.__quirePdfStats === 'function' ? window.__quirePdfStats() : null`);
const memAfterTurns = memSample("turns");
const turnLabel = await ev(`document.querySelector('.page-input')?.value || document.querySelector('.fb-page')?.textContent?.trim() || null`);

// 2) Jump to page 100 via the sidebar page list (both apps use this as their own jump mechanism).
let jumpMs = -1;
let jumpLabel = null;
{
  const started = Date.now();
  await ev(`(() => { const items=[...document.querySelectorAll('.side-item, .side-page')]; items[99]?.click(); return items.length; })()`);
  const ok = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const pg=document.querySelectorAll('.pdf-page')[99]; const img=pg?.querySelector('img'); if(!img || !img.complete || !img.naturalWidth) return false; const cr=content.getBoundingClientRect(), pr=pg.getBoundingClientRect(); return pr.top < cr.bottom - 40 && pr.bottom > cr.top + 40; })()`, 20000);
  jumpMs = ok < 0 ? null : Date.now() - started;
  await sleep(300);
  jumpLabel = await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const a=r.querySelector('.side-item.active, .side-page.active'); return document.querySelector('.page-input')?.value || document.querySelector('.fb-page')?.textContent?.trim() || null; })()`);
}
const memAfterJump = memSample("jump100");

// 3) Zoom in once: wait for the visible page image to be re-rendered at a new bitmap width.
let zoomMs = -1;
let zoomBefore = null, zoomAfter = null, zoomWBefore = null, zoomWAfter = null;
{
  zoomBefore = await ev(`document.querySelector('.zoom-pct')?.textContent || null`);
  zoomWBefore = await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const cr=content.getBoundingClientRect(); const pg=[...document.querySelectorAll('.pdf-page')].find(p => { const pr=p.getBoundingClientRect(); return pr.top < cr.bottom - 40 && pr.bottom > cr.top + 40 && p.querySelector('img')?.complete && p.querySelector('img')?.naturalWidth > 0; }); return pg ? pg.querySelector('img').naturalWidth : 0; })()`);
  const started = Date.now();
  const clicked = await ev(`(() => { const b=document.querySelector('.fb-btn[title="放大"]') || [...document.querySelectorAll('button')].find(x => (x.getAttribute('title')||'').startsWith('放大') && x.offsetParent!==null); if(!b) return false; b.click(); return true; })()`);
  if (clicked) {
    const ok = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const cr=content.getBoundingClientRect(); const pg=[...document.querySelectorAll('.pdf-page')].find(p => { const pr=p.getBoundingClientRect(); return pr.top < cr.bottom - 40 && pr.bottom > cr.top + 40; }); const img=pg?.querySelector('img'); return !!img && img.complete && img.naturalWidth>0 && img.naturalWidth !== ${zoomWBefore || 0}; })()`, 15000);
    zoomMs = ok < 0 ? null : Date.now() - started;
    await sleep(200);
    zoomAfter = await ev(`document.querySelector('.zoom-pct')?.textContent || null`);
    zoomWAfter = await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const cr=content.getBoundingClientRect(); const pg=[...document.querySelectorAll('.pdf-page')].find(p => { const pr=p.getBoundingClientRect(); return pr.top < cr.bottom - 40 && pr.bottom > cr.top + 40; }); return pg?.querySelector('img')?.naturalWidth || 0; })()`);
  }
}
const memAfterZoom = memSample("zoom");
const statsAfterZoom = await ev(`typeof window.__quirePdfStats === 'function' ? window.__quirePdfStats() : null`);

// 4) Tab switching (new app only; second instance opens utf-8.txt, then switch bench <-> txt twice).
let switchToBenchMs = [], switchToTxtMs = [], switchNote = null;
if (version === "new") {
  const c2 = spawn(exe, [txt], { env, stdio: "ignore", cwd: root });
  try {
    const opened = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active'); return !!r && r.querySelector('.doc-name')?.textContent === 'utf-8.txt' && !!r.querySelector('.plain-text'); })()`, 15000);
    if (opened < 0) switchNote = "second instance text tab did not become active";
    await sleep(250);
    for (let cycle = 0; cycle < 2; cycle++) {
      let started = Date.now();
      await ev(`(() => { const b=[...document.querySelectorAll('.tb-tab-main')].find(x => x.textContent.includes('bench-200.pdf')); b?.click(); return !!b; })()`);
      const okB = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active'); if(!r || r.querySelector('.doc-name')?.textContent !== 'bench-200.pdf') return false; const content=r.querySelector('.content'); const cr=content.getBoundingClientRect(); return [...r.querySelectorAll('.pdf-page')].some(p => { const pr=p.getBoundingClientRect(); const img=p.querySelector('img'); return pr.top < cr.bottom && pr.bottom > cr.top && img && img.complete && img.naturalWidth>0; }); })()`, 15000);
      switchToBenchMs.push(okB < 0 ? null : Date.now() - started);
      await sleep(200);
      started = Date.now();
      await ev(`(() => { const b=[...document.querySelectorAll('.tb-tab-main')].find(x => x.textContent.includes('utf-8.txt')); b?.click(); return !!b; })()`);
      const okT = await waitExpr(`(() => { const r=document.querySelector('.reader.is-active'); return !!r && r.querySelector('.doc-name')?.textContent === 'utf-8.txt' && !!r.querySelector('.plain-text')?.textContent?.includes('会议记录'); })()`, 15000);
      switchToTxtMs.push(okT < 0 ? null : Date.now() - started);
      await sleep(200);
    }
  } catch (e) {
    switchNote = String(e);
  }
  try { c2.kill(); } catch { /* ignore */ }
}
const memFinal = memSample("final");
const statsFinal = await ev(`typeof window.__quirePdfStats === 'function' ? window.__quirePdfStats() : null`);
const tabs = await ev(`[...document.querySelectorAll('.tb-tab-name')].map(x => x.textContent)`);

const result = {
  version, leaf, exe, port,
  timestamps: { t0: new Date(t0).toISOString(), tConnectMs: tConnect, domReadyMs, firstBitmapMs },
  info, stats0, statsAfterTurns, statsAfterZoom, statsFinal,
  turnMs, turnLabel,
  jumpMs, jumpLabel,
  zoomMs, zoomBefore, zoomAfter, zoomWBefore, zoomWAfter,
  switchToBenchMs, switchToTxtMs, switchNote,
  memInitial, memAfterTurns, memAfterJump, memAfterZoom, memFinal,
  tabs,
};
const outFile = path.join(root, "verification", "next-stage", "logs", `q09-bench-${version}-${leaf}.json`);
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
try { c.close(); } catch { /* ignore */ }
try { child.kill(); } catch { /* ignore */ }
await sleep(400);
process.exit(0);