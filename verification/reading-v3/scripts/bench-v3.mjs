// Quire reading-v3 真机基准：同机、同文件、同缩放、旧新交替。
// 记录首页、首张正确位图、第 100 页、首次搜索命中、十份混合文档、关闭后静置、
// 连续开关 20 次（关标签→首页最近阅读重开）的耗时与进程树内存（工作集/私有字节），并对比包体。
// 用法: node verification/reading-v3/scripts/bench-v3.mjs --old <old.exe> --new <new.exe> --out <dir> [--rounds 3]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchQuire, memSample, benchPdf, samplesDir, parseArgs, ensureDirs, writeJson, liveQuirePids } from "../../daynight-v2/scripts/harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const args = parseArgs();
const oldExe = path.resolve(args.old || path.join(repoRoot, "builds", "0.2.0-daynight-local2", "quire.exe"));
const newExe = path.resolve(args.new || path.join(repoRoot, "builds", "0.2.0-reading-v3", "quire.exe"));
const outDir = path.resolve(args.out || path.join(repoRoot, "verification", "reading-v3", "evidence", "perf"));
const rounds = Number(args.rounds || 3);
const pdf = path.resolve(args.pdf || benchPdf);
const sample = (n) => path.join(repoRoot, "verification", "reading-v3", "samples", n);
const tenDocs = [
  pdf, path.join(samplesDir, "appendix.pdf"), path.join(samplesDir, "slides.pdf"),
  path.join(samplesDir, "walk.md"), path.join(samplesDir, "utf-8.txt"),
  path.join(samplesDir, "club.docx"), path.join(samplesDir, "club.pptx"), path.join(samplesDir, "club.xlsx"),
  sample("pages.docx"), sample("budget.xlsx"),
];
ensureDirs(outDir);
const hr = () => Number(process.hrtime.bigint()) / 1e6;
const iso = () => new Date().toISOString();
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, timeoutMs, label) {
  const t = hr();
  while (hr() - t < timeoutMs) {
    try { const v = await fn(); if (v) return { ok: true, ms: +(hr() - t).toFixed(1), value: v }; } catch {}
    await sleepMs(15);
  }
  return { ok: false, ms: null, timedOut: true, timeoutMs, label };
}

const SHEET = ".reader.is-active .pdf-sheet";
const firstBitmapExpr = `(() => { const r=document.querySelector('.reader.is-active'); if(!r) return false; const s=r.querySelector('.pdf-sheet'); const i=s?.querySelector('img'); const c=r.querySelector('.content'); if(!c||!s||!i) return false; const b=s.getBoundingClientRect(), cr=c.getBoundingClientRect(); const vis = Math.max(0, Math.min(b.right,cr.right)-Math.max(b.left,cr.left)) * Math.max(0, Math.min(b.bottom,cr.bottom)-Math.max(b.top,cr.top)) / Math.max(1,b.width*b.height); return !!(i.complete && i.naturalWidth>0 && !i.classList.contains('pdf-stale') && vis>0.5); })()`;
const pageExpr = (idx) => `(() => { const r=document.querySelector('.reader.is-active'); if(!r) return false; const s=r.querySelectorAll('.pdf-sheet')[${idx}]; const c=r.querySelector('.content'); if(!c||!s) return false; const i=s.querySelector('img'); const b=s.getBoundingClientRect(), cr=c.getBoundingClientRect(); const vis=Math.max(0,Math.min(b.right,cr.right)-Math.max(b.left,cr.left))*Math.max(0,Math.min(b.bottom,cr.bottom)-Math.max(b.top,cr.top))/Math.max(1,b.width*b.height); return !!(i && i.complete && i.naturalWidth>0 && !i.classList.contains('pdf-stale') && vis>0.5); })()`;

function freshProfile(name) {
  const p = path.join(outDir, "profiles", name);
  fs.rmSync(p, { recursive: true, force: true });
  return p;
}

async function mem(profile, pid, label) {
  try { const s = memSample(profile, pid); return { label, at: iso(), wsMiB: s.wsMiB, privateMiB: s.privateMiB, quireCount: s.quireCount, webviewCount: s.webviewCount, pids: s.pids }; }
  catch (e) { return { label, at: iso(), error: String(e).slice(0, 120) }; }
}

async function closeApp(q) {
  try { await q.close(); } catch {}
  const t = hr();
  while (hr() - t < 8000) { if (liveQuirePids().length === 0) break; await sleepMs(120); }
}

async function homeCase(exe, tag) {
  const profile = freshProfile(`home-${tag}`);
  const t0 = hr();
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, profile, files: [], tag: `home-${tag}` });
    const ok = await poll(() => q.evalJS(`(() => !!document.querySelector('.home') && !!document.querySelector('.home-title'))()`), 20000, "home");
    const m = await mem(profile, q.proc.pid, "home");
    return { ok: ok.ok, ms: ok.ok ? +(hr() - t0).toFixed(1) : null, timedOut: !!ok.timedOut, memory: m };
  } finally { if (q) await closeApp(q); }
}

async function pdfCase(exe, tag) {
  const profile = freshProfile(`pdf-${tag}`);
  const rec = { ok: false, memory: [] };
  let q = null;
  try {
    const t0 = hr();
    q = await launchQuire({ exe, outDir, profile, files: [pdf], tag: `pdf-${tag}` });
    rec.connectMs = +(hr() - t0).toFixed(1);
    const bmp = await poll(() => q.evalJS(firstBitmapExpr), 30000, "firstBitmap");
    rec.firstBitmapMs = bmp.ok ? +(hr() - t0).toFixed(1) : null;
    rec.firstBitmapTimedOut = !!bmp.timedOut;
    await sleepMs(600);
    rec.memory.push(await mem(profile, q.proc.pid, "afterFirstBitmap"));

    // 第 100 页：点击已有页面列表第 100 项
    const jt = hr();
    const clicked = await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const items=[...r.querySelectorAll('.side-page, .side-item')]; if(!items[99]) return false; items[99].click(); return true; })()`);
    const p100 = await poll(() => q.evalJS(pageExpr(99)), 20000, "page100");
    rec.page100 = { clicked, ok: p100.ok, ms: p100.ok ? +(hr() - jt).toFixed(1) : null, timedOut: !!p100.timedOut };
    await sleepMs(400);
    rec.memory.push(await mem(profile, q.proc.pid, "afterPage100"));

    // 首次搜索命中：Ctrl+F（若版本支持），输入 Page 100，等命中数与当页高亮同时出现
    await q.key("f", { code: "KeyF", windowsVirtualKeyCode: 70, ctrl: true });
    await sleepMs(180);
    const hasFind = await q.evalJS(`!!document.querySelector('input[data-testid="find-input"], .find-bar input')`);
    if (!hasFind) {
      rec.firstSearchHit = { supported: false, ms: null, reason: "当前版本没有查找条" };
    } else {
      const st = hr();
      await q.typeText("Page 100");
      const hit = await poll(() => q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const cnt=(r.querySelector('[data-testid="find-count"]')?.textContent || r.querySelector('.find-count')?.textContent || '').trim(); const hl=r.querySelector('.pdf-text-hit-active, .pdf-find-hit.is-active, .pdf-find-active'); return cnt && hl ? cnt : false; })()`), 30000, "firstSearchHit");
      rec.firstSearchHit = { supported: true, ok: hit.ok, ms: hit.ok ? +(hr() - st).toFixed(1) : null, timedOut: !!hit.timedOut, countText: hit.value || null };
      await sleepMs(300);
      rec.memory.push(await mem(profile, q.proc.pid, "afterSearchHit"));
      await q.key("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
    }

    // 关闭文档回首页后静置
    const closeT = hr();
    await q.click(".tb-tab.active .tb-tab-x", 0, 80);
    const home = await poll(() => q.evalJS(`!!document.querySelector('.home')`), 8000, "homeAfterClose");
    rec.closeToHomeMs = home.ok ? +(hr() - closeT).toFixed(1) : null;
    await sleepMs(2200);
    rec.memory.push(await mem(profile, q.proc.pid, "closedIdle2s"));
    rec.ok = !!(rec.firstBitmapMs && rec.page100.ok);
    return rec;
  } catch (e) {
    rec.error = String(e?.stack || e).slice(0, 500);
    return rec;
  } finally {
    if (q) await closeApp(q);
    rec.pidsAfterExit = liveQuirePids();
  }
}

async function tenDocsCase(exe, tag) {
  const profile = freshProfile(`ten-${tag}`);
  const rec = { memory: [] };
  let q = null;
  try {
    const t0 = hr();
    q = await launchQuire({ exe, outDir, profile, files: tenDocs, tag: `ten-${tag}` });
    const tabs = await poll(() => q.evalJS(`document.querySelectorAll('.tb-tab-main').length === 10`), 20000, "tenTabs");
    rec.tabsReadyMs = tabs.ok ? +(hr() - t0).toFixed(1) : null;
    const active = await poll(() => q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); if(!r) return false; const v=r.querySelector('.office-view:not(.is-hidden)'); return !!(v && !v.querySelector('.office-loading') && (v.querySelector('.office-host')?.childElementCount || 0) > 0); })()`), 30000, "tenActive");
    rec.activeReadyMs = active.ok ? +(hr() - t0).toFixed(1) : null;
    rec.activeTimedOut = !!active.timedOut;
    await sleepMs(2500);
    rec.memory.push(await mem(profile, q.proc.pid, "tenDocsSettled"));
    // 逐个切标签，确认每份文档可切换并记录切换耗时
    const switches = [];
    for (let i = 0; i < 10; i++) {
      const st = hr();
      await q.evalJS(`(() => { const tabs=[...document.querySelectorAll('.tb-tab-main')]; tabs[${i}]?.click(); return !!tabs[${i}]; })()`);
      await sleepMs(60);
      const ok = await poll(() => q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); if(!r) return false; const p=r.querySelector('.prose'); const o=r.querySelector('.office-view:not(.is-hidden)'); const s=r.querySelector('.pdf-sheet img'); const t=r.querySelector('.txt-page'); return !!(p || (o && !o.querySelector('.office-loading') && (o.querySelector('.office-host')?.childElementCount||0)>0) || (s && s.complete && s.naturalWidth>0) || (t && t.textContent.length>0)); })()`), 15000, "switch");
      switches.push(ok.ok ? +(hr() - st).toFixed(1) : null);
    }
    rec.tabSwitchMs = switches;
    await sleepMs(500);
    rec.memory.push(await mem(profile, q.proc.pid, "afterTenSwitches"));
    return rec;
  } catch (e) { rec.error = String(e?.stack || e).slice(0, 500); return rec; }
  finally { if (q) await closeApp(q); }
}

async function cycles20(exe, tag) {
  const profile = freshProfile(`cycles-${tag}`);
  const rec = { count: 20, cycleMs: [], memory: [], errors: [] };
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, profile, files: [pdf], tag: `cycles-${tag}` });
    await poll(() => q.evalJS(firstBitmapExpr), 30000, "cycle-initial");
    await sleepMs(600);
    rec.memory.push(await mem(profile, q.proc.pid, "beforeCycles"));
    for (let i = 1; i <= 20; i++) {
      const st = hr();
      try {
        await q.evalJS(`(() => { const x=document.querySelector('.tb-tab.active .tb-tab-x'); if(!x) return false; x.click(); return true; })()`);
        const home = await poll(() => q.evalJS(`!!document.querySelector('.home')`), 8000, "cycleHome");
        const reopen = await q.evalJS(`(() => { const cards=[...document.querySelectorAll('.recent-main')]; if(!cards.length) return false; cards[0].click(); return true; })()`);
        const bmp = await poll(() => q.evalJS(firstBitmapExpr), 15000, "cycleBitmap");
        rec.cycleMs.push({ cycle: i, ms: +(hr() - st).toFixed(1), home: home.ok, reopen, bitmap: bmp.ok });
      } catch (e) { rec.errors.push(`cycle ${i}: ${String(e).slice(0, 160)}`); break; }
      if ([1, 5, 10, 20].includes(i)) { await sleepMs(300); rec.memory.push(await mem(profile, q.proc.pid, `cycle${i}`)); }
    }
    await q.evalJS(`(() => { const x=document.querySelector('.tb-tab.active .tb-tab-x'); if(x) x.click(); return true; })()`);
    await sleepMs(2000);
    rec.memory.push(await mem(profile, q.proc.pid, "afterCyclesClosedIdle2s"));
    const nums = rec.cycleMs.map((c) => c.ms).filter((n) => typeof n === "number");
    rec.totalMs = nums.length ? +nums.reduce((a, b) => a + b, 0).toFixed(1) : null;
    rec.medianMs = nums.length ? +nums.sort((a, b) => a - b)[Math.floor(nums.length / 2)].toFixed(1) : null;
    rec.completed = rec.cycleMs.filter((c) => c.home && c.bitmap).length;
    return rec;
  } catch (e) { rec.errors.push(String(e?.stack || e).slice(0, 400)); return rec; }
  finally { if (q) await closeApp(q); }
}

const report = {
  startedAt: iso(), oldExe, newExe, pdf, rounds,
  packageBytes: { old: fs.statSync(oldExe).size, new: fs.statSync(newExe).size },
  packageSha256: {}, roundsData: [], tenDocs: {}, cycles20: {}, searchNote: "首张搜索命中仅在支持 PDF 查找的版本上测得；旧版无查找条记为 supported:false。",
};
import crypto from "node:crypto";
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
report.packageSha256 = { old: sha(oldExe), new: sha(newExe) };

for (let r = 1; r <= rounds; r++) {
  const order = r % 2 === 1 ? [["old", oldExe], ["new", newExe]] : [["new", newExe], ["old", oldExe]];
  for (const [label, exe] of order) {
    const tag = `${label}-r${r}`;
    const row = { round: r, label, startedAt: iso() };
    row.home = await homeCase(exe, tag);
    row.pdf = await pdfCase(exe, tag);
    row.tenDocs = await tenDocsCase(exe, tag);
    report.roundsData.push(row);
    console.log(`round ${r} ${label}: home=${row.home.ms}ms firstBitmap=${row.pdf.firstBitmapMs}ms p100=${row.pdf.page100?.ms}ms search=${row.pdf.firstSearchHit?.ms}ms tenActive=${row.tenDocs.activeReadyMs}ms`);
  }
}
for (const [label, exe] of [["old", oldExe], ["new", newExe]]) {
  report.cycles20[label] = await cycles20(exe, `${label}-20`);
  console.log(`cycles20 ${label}: completed=${report.cycles20[label].completed} total=${report.cycles20[label].totalMs}ms median=${report.cycles20[label].medianMs}ms`);
}
report.finishedAt = iso();
writeJson(path.join(outDir, "bench-v3.json"), report);
console.log("wrote", path.join(outDir, "bench-v3.json"));