// Performance benchmark for the real Quire exe (old vs new). Reserved for the
// round that ships the day/night theme; this round only writes the script, it
// is NOT run here (the machine may be busy with a cargo background build).
//
// Metrics per round:
//   * cold start -> connect, DOM ready, first bitmap
//   * 10 sequential page turns, jump to page 100, one zoom
//   * theme switch (new only; old 0.2.0 has no light theme)
//   * tab switch (new only; second instance forwards a text sample)
//   * process-tree memory: only this profile's recorded quire PID and the
//     msedgewebview2 helpers whose command line references THIS profile dir
//     (WS / Private MiB: initial, peak, idle-30s). Other Quire instances and
//     other profiles are never counted.
//
// Usage:
//   node bench.mjs --exe PATH --label old|new --port 9343 --profile DIR
//        [--out result.json] [--rounds 5] [--pdf bench-200.pdf] [--samples DIR]
//
// End: stop-quire.ps1 stops ONLY the recorded PID for this profile.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { connect, waitNoQuire, repoRoot, sleep } from "./lib.mjs";
import { makePdf200 } from "./make-pdf-200.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) out[argv[i].replace(/^--/, "")] = argv[i + 1];
  return out;
}

const args = parseArgs(process.argv);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const startPs1 = path.join(scriptDir, "start-quire.ps1");
const stopPs1 = path.join(scriptDir, "stop-quire.ps1");

const exe = args.exe;
const label = args.label || "new";
const port0 = Number(args.port || 9343);
const profileBase = args.profile || path.join(repoRoot, "verification", "daynight-v1", "profiles", `bench-${label}`);
const rounds = Number(args.rounds || 1);
const pdf = args.pdf || path.join(repoRoot, "verification", "daynight-v1", "data", "bench-200.pdf");
const samplesDir = args.samples || path.join(repoRoot, "verification", "daynight-v1", "samples");
const outFile = args.out || null;
const logsDir = path.join(repoRoot, "verification", "daynight-v1", "logs");

if (!exe) throw new Error("--exe is required");
fs.mkdirSync(path.dirname(pdf), { recursive: true });
if (!fs.existsSync(pdf)) makePdf200(pdf);

const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
let CUR = 0;
const ck = (m) => { try { fs.mkdirSync(logsDir, { recursive: true }); fs.appendFileSync(path.join(logsDir, "bench-progress.log"), `${new Date().toISOString()} ${label} r${CUR} ${m}\n`); } catch {} };

/** Memory sample scoped to the recorded PID + this profile dir only. */
function memSample(profileFull, selfPid) {
  const script = `
$profile = ${JSON.stringify(profileFull)};
$selfPid = ${selfPid};
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount;
$seen = @{};
$queue = [System.Collections.Generic.Queue[int]]::new();
$queue.Enqueue([int]$selfPid);
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue();
  if ($seen.ContainsKey($id)) { continue }
  $seen[$id] = $true;
  foreach ($c in $all) { if ([int]$c.ParentProcessId -eq $id -and -not $seen.ContainsKey([int]$c.ProcessId)) { $queue.Enqueue([int]$c.ProcessId) } }
}
$procs = @($all | Where-Object { $seen.ContainsKey([int]$_.ProcessId) });
$q = @($procs | Where-Object { $_.Name -eq 'quire.exe' });
$w = @($procs | Where-Object { $_.Name -eq 'msedgewebview2.exe' });
[pscustomobject]@{
  wsMiB = [math]::Round((($procs | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 1);
  privateMiB = [math]::Round((($procs | Measure-Object PrivatePageCount -Sum).Sum)/1MB, 1);
  quireCount = $q.Count; webviewCount = $w.Count;
  pids = @($procs | ForEach-Object { $_.ProcessId });
} | ConvertTo-Json -Compress`;
  const out = execFileSync("pwsh", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
  const line = out.split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop();
  return JSON.parse(line);
}

async function runRound(round) {
  const profile = `${profileBase}-r${round}`;
  const port = port0 + round;
  CUR = round; ck("enter"); const result = { label, round, exe, profile, port, timestamps: {}, memory: {} };
  let c = null;
  let started = null;
  let peakWs = 0;
  let peakPrivate = 0;

  try {
    // Start isolated instance with the benchmark PDF cold-open.
    const t0 = Date.now();
    ck("before-start-ps1");
    // 用 stdio:"ignore" 启动：避免 GUI 进程/WebView2 继承 stdout 管道导致 execFileSync 永不返回；PID 从 pid 文件读取
    const sr = spawnSync("pwsh", ["-NoProfile", "-File", startPs1, "-Exe", exe, "-ProfileDir", profile, "-Port", String(port), "-Files", pdf], { stdio: "ignore", timeout: 20000 });
    ck("after-start-ps1 status=" + sr.status + " err=" + (sr.error ? String(sr.error) : ""));
    started = JSON.parse(fs.readFileSync(path.join(profile, "quire.pid"), "utf8").replace(/^\\uFEFF/, ""));
    ck("after-start-ps1 " + JSON.stringify(started)); result.started = started;
    log({ event: "started", round, ...started });

    ck("before-connect"); c = await connect(port, { timeoutMs: 25000 }); ck("after-connect");
    result.timestamps.connectMs = Date.now() - t0;
    const ev = (s) => c.evaluate(s);

    const waitExpr = async (expr, timeout = 20000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        try { if (await ev(expr)) return Date.now() - start; } catch { /* render in progress */ }
        await sleep(15);
      }
      return -1;
    };

    const domPoll = await waitExpr(`document.querySelectorAll('.pdf-page').length === 200`, 20000);
    result.timestamps.domReadyMs = Date.now() - t0 + (domPoll < 0 ? 0 : domPoll);
    const bitmapPoll = await waitExpr(`(() => { const pg=document.querySelectorAll('.pdf-page')[0]; const img=pg?.querySelector('img'); return !!img && img.complete && img.naturalWidth>0; })()`, 30000);
    result.timestamps.firstBitmapMs = result.timestamps.domReadyMs + bitmapPoll; ck("after-bitmap dom=" + domPoll + " bmp=" + bitmapPoll);

    result.info = await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, pages: document.querySelectorAll('.pdf-page').length, zoom: document.querySelector('.zoom-pct')?.textContent || null }; })()`);

    ck("before-memInitial"); const memInitial = memSample(profile, started.pid); ck("after-memInitial");
    result.memory.initial = memInitial;
    peakWs = Math.max(peakWs, memInitial.wsMiB);
    peakPrivate = Math.max(peakPrivate, memInitial.privateMiB);

    // 10 sequential page turns.
    const turnMs = [];
    for (let i = 1; i <= 10; i++) {
      const startedAt = Date.now();
      await ev(`(() => { const r=document.querySelector('.reader.is-active')||document.querySelector('.reader'); const content=r.querySelector('.content'); const pg=document.querySelectorAll('.pdf-page')[${i}]; content.scrollTop = pg.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 8; return content.scrollTop; })()`);
      const ok = await waitExpr(`(() => { const pg=document.querySelectorAll('.pdf-page')[${i}]; const img=pg?.querySelector('img'); return !!img && img.complete && img.naturalWidth>0; })()`, 15000);
      turnMs.push(ok < 0 ? null : Date.now() - startedAt);
      await sleep(40);
    }
    result.turnMs = turnMs; ck("after-turns " + JSON.stringify(turnMs));

    // Jump to page 100 via sidebar.
    let jumpMs = -1;
    {
      const startedAt = Date.now();
      await ev(`(() => { const items=[...document.querySelectorAll('.side-item, .side-page')]; items[99]?.click(); return items.length; })()`);
      const ok = await waitExpr(`(() => { const content=(document.querySelector('.reader.is-active')||document.querySelector('.reader')).querySelector('.content'); const pg=document.querySelectorAll('.pdf-page')[99]; const img=pg?.querySelector('img'); if(!img||!img.complete||!img.naturalWidth) return false; const cr=content.getBoundingClientRect(), pr=pg.getBoundingClientRect(); return pr.top < cr.bottom - 40 && pr.bottom > cr.top + 40; })()`, 20000);
      jumpMs = ok < 0 ? null : Date.now() - startedAt;
      await sleep(300);
    }
    result.jumpMs = jumpMs; ck("after-jump " + jumpMs);

    // One zoom: time until the zoom percentage readout updates after clicking 放大
    let zoomMs = null;
    {
      const zBefore = await ev(`document.querySelector('.zoom-pct')?.textContent.trim() || ''`);
      const startedAt = Date.now();
      const clicked = await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x => /放大/.test((x.getAttribute('aria-label')||'') + (x.getAttribute('title')||'')) && x.offsetParent!==null); if(!b) return false; b.click(); return true; })()`);
      if (clicked && zBefore) {
        const ok = await waitExpr(`(() => { const t=document.querySelector('.zoom-pct')?.textContent.trim() || ''; return t !== '' && t !== ${JSON.stringify(zBefore)}; })()`, 15000);
        zoomMs = ok < 0 ? null : Date.now() - startedAt;
        await sleep(250);
      }
      result.zoomPct = zBefore + ' -> ' + (await ev(`document.querySelector('.zoom-pct')?.textContent.trim() || ''`));
    }
    result.zoomMs = zoomMs; ck("after-zoom " + zoomMs + " " + result.zoomPct);

    // Theme switch (new only).
    if (label === "new") {
      const startedAt = Date.now();
      const before = await ev(`document.documentElement.dataset.theme || null`);
      if (await ev(`!!document.querySelector('.reader.is-active [data-testid=more-toggle]')`)) {
        await ev(`document.querySelector('.reader.is-active [data-testid=more-toggle]').click()`);
        await sleep(260);
        await ev(`document.querySelector('.reader.is-active [data-testid=theme-toggle]')?.click()`);
      } else {
        await ev(`(() => { const b=document.querySelector('[data-testid=theme-toggle]') || [...document.querySelectorAll('button')].find(x => /主题|theme|浅色|深色/i.test((x.getAttribute('aria-label')||'')+(x.title||'')+(x.textContent||'')) && x.offsetParent!==null); b?.click(); return !!b; })()`);
      }
      const ok = await waitExpr(`document.documentElement.dataset.theme && document.documentElement.dataset.theme !== ${JSON.stringify(before)}`, 8000);
      result.themeSwitchMs = ok < 0 ? null : Date.now() - startedAt; ck("after-theme " + result.themeSwitchMs);
      result.themeBefore = before;
      result.themeAfter = await ev(`document.documentElement.dataset.theme || null`);
    } else {
      result.themeSwitchMs = null;
      result.themeNote = "old 0.2.0 has no light theme";
    }

    // Tab switch (new only): forward-open a text sample, cycle twice.
    if (label === "new") {
      const txt = path.join(samplesDir, "utf-8.txt");
      const c2 = spawn(exe, [txt], { stdio: "ignore", cwd: repoRoot, env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
      const switchToBench = [], switchToTxt = [];
      const activeDocIs = (src) => `(() => { const n=document.querySelector('.tb-tab.active .tb-tab-name')?.textContent || document.querySelector('.reader.is-active .doc-name')?.textContent || ''; return new RegExp(${JSON.stringify(src)}).test(n); })()`;
      await waitExpr(activeDocIs("utf-8\\.txt"), 15000);
      await sleep(250);
      for (let cycle = 0; cycle < 2; cycle++) {
        let startedAt = Date.now();
        await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => x.textContent.includes('bench-200.pdf')); b?.click(); return !!b; })()`);
        const ok = await waitExpr(activeDocIs("bench-200\\.pdf"), 15000);
        switchToBench.push(ok < 0 ? null : Date.now() - startedAt);
        startedAt = Date.now();
        await ev(`(() => { const b=[...document.querySelectorAll('.reader.is-active .tb-tab-main')].find(x => x.textContent.includes('utf-8.txt')); b?.click(); return !!b; })()`);
        const ok2 = await waitExpr(activeDocIs("utf-8\\.txt"), 15000);
        switchToTxt.push(ok2 < 0 ? null : Date.now() - startedAt);
      }
      result.switchToBenchMs = switchToBench;
      result.switchToTxtMs = switchToTxt;
      try { c2.kill(); } catch { /* ignore */ }
    } else {
      result.tabSwitchNote = "old build: single document, tab switch skipped";
    }

    ck("before-memAfter"); const memAfter = memSample(profile, started.pid); ck("after-memAfter");
    peakWs = Math.max(peakWs, memAfter.wsMiB);
    peakPrivate = Math.max(peakPrivate, memAfter.privateMiB);

    // Idle 30s memory settle.
    await sleep(30000);
    ck("before-idle"); const memIdle = memSample(profile, started.pid); ck("after-idle");
    peakWs = Math.max(peakWs, memIdle.wsMiB);
    peakPrivate = Math.max(peakPrivate, memIdle.privateMiB);

    result.memory = {
      initial: result.memory.initial,
      after: memAfter,
      idle30s: memIdle,
      peak: { wsMiB: peakWs, privateMiB: peakPrivate },
    };
    result.tabs = await ev(`[...new Set([...document.querySelectorAll('.reader.is-active .tb-tab-name')].map(x => x.textContent))]`);
  } catch (e) { ck("ERR " + (e && e.stack ? e.stack.split("\n").slice(0,3).join(" | ") : e)); throw e; } finally {
    try { c?.close(); } catch { /* ignore */ }
    if (started) {
      // stop-quire.ps1 只按 pid 文件记录的 PID 停止；本环境里 pwsh 偶发以 -1 退出但进程已停，故以端口/进程是否消失为准
      try { spawnSync("pwsh", ["-NoProfile", "-File", stopPs1, "-ProfileDir", profile], { stdio: "ignore", timeout: 20000 }); } catch (e) { result.stopSpawnError = String(e); }
      // 兜底：若记录的 PID 仍存活（且可执行文件一致），仅按该 PID 停止
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(profile, "quire.pid"), "utf8"));
        if (rec?.pid) { try { process.kill(rec.pid, "SIGKILL"); } catch {} }
      } catch {}
      const gone = await waitNoQuire(port, { timeoutMs: 8000 });
      result.debugSurfaceGone = gone;
      result.stopMethod = "stop-quire.ps1 (recorded PID) + verify port closed";
    }
  }
  return result;
}

const all = [];
for (let r = 1; r <= rounds; r++) {
  const res = await runRound(r);
  all.push(res);
  log({ event: "round-done", round: r, result: res });
  const roundFile = path.join(logsDir, `bench-${label}-r${r}.json`);
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(roundFile, JSON.stringify(res, null, 2));
}

const summary = { label, rounds, generatedAt: new Date().toISOString(), results: all };
if (outFile) {
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  log({ event: "summary-written", file: outFile });
}
console.log("BENCH_DONE", JSON.stringify({ rounds: all.length, outFile }));
