// Isolated real-exe harness for daynight-v2 rework evidence.
// Explicit --exe / --out-dir / --profile; never touches real user profiles,
// never kills by process name, and stops only the PID recorded for its profile.

import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect, sleep, waitNoQuire } from "../../daynight-v1/scripts/lib.mjs";

export { sleep };
export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..", "..");
export const samplesDir = path.join(repoRoot, "verification", "daynight-v1", "samples");
export const benchPdf = path.join(repoRoot, "verification", "daynight-v1", "data", "bench-200.pdf");

export function parseArgs(argv = process.argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[k] = true;
    else { out[k] = next; i++; }
  }
  return out;
}

export function ensureDirs(...dirs) {
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

export function pwsh(script, timeout = 30000) {
  return execFileSync("pwsh", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    timeout,
    windowsHide: true,
  }).trim();
}

/** List live quire.exe PIDs without touching them. */
export function liveQuirePids() {
  try {
    const out = pwsh("Get-Process -Name quire -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id }");
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

export function assertNoOtherQuire(allowPids = []) {
  const pids = liveQuirePids().filter((p) => !allowPids.includes(p));
  if (pids.length) {
    throw new Error(
      `A Quire instance is already running (pid ${pids.join(",")}). ` +
      `Refusing to launch a second instance that could forward samples into the real session. ` +
      `Close it first or run when none is running.`,
    );
  }
}

export async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => { srv.once("error", reject); srv.listen(0, "127.0.0.1", resolve); });
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}

/** Isolated profile dir: must be under the explicit --out-dir (or an explicit --profile path). */
export function resolveProfile(outDir, explicitProfile, tag) {
  const base = path.resolve(outDir, "profiles");
  fs.mkdirSync(base, { recursive: true });
  if (explicitProfile) {
    const full = path.resolve(explicitProfile);
    if (!full.startsWith(path.resolve(outDir))) {
      throw new Error(`Isolated profile must stay under --out-dir (${outDir}); got ${full}`);
    }
    fs.mkdirSync(full, { recursive: true });
    return full;
  }
  const full = path.join(base, `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(full, { recursive: true });
  return full;
}

/** Process-tree memory scoped strictly to recorded PID descendants. */
export function memSample(profileFull, selfPid) {
  const script = `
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
$web = @($procs | Where-Object { $_.Name -eq 'msedgewebview2.exe' });
[pscustomobject]@{
  ts = (Get-Date).ToUniversalTime().ToString('o');
  wsMiB = [math]::Round((($procs | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 1);
  privateMiB = [math]::Round((($procs | Measure-Object PrivatePageCount -Sum).Sum)/1MB, 1);
  quireCount = @($procs | Where-Object { $_.Name -eq 'quire.exe' }).Count;
  webviewCount = $web.Count;
  pids = @($procs | ForEach-Object { [int]$_.ProcessId });
  webviewPids = @($web | ForEach-Object { [int]$_.ProcessId });
} | ConvertTo-Json -Compress`;
  const out = execFileSync("pwsh", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  }).trim();
  const line = out.split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop();
  return JSON.parse(line);
}

/** Quote a string as a PowerShell single-quoted literal (backslashes stay literal). */
export function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** Stop ONLY the recorded PID (path verified) and WebView2 helpers whose command line references this profile. */
export function stopProfile(profileFull, expectedExe, waitMs = 8000) {
  const pidFile = path.join(profileFull, "quire.pid");
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(pidFile, "utf8").replace(/^\uFEFF/, "")); } catch { /* ignore */ }
  const targetPid = rec?.pid;
  if (targetPid) {
    try {
      const cmd = `
$p = Get-Process -Id ${Number(targetPid)} -ErrorAction SilentlyContinue;
if ($p) {
  $expected = ${psQuote(expectedExe || rec.exe || "")};
  if ($expected -and $p.Path -and ($p.Path.ToLower() -ne $expected.ToLower())) { Write-Output "MISMATCH"; exit 2 }
  try { $null = $p.CloseMainWindow() } catch {}
  Start-Sleep -Milliseconds 700;
  $p2 = Get-Process -Id ${Number(targetPid)} -ErrorAction SilentlyContinue;
  if ($p2) { try { Stop-Process -Id ${Number(targetPid)} -Force -ErrorAction Stop } catch {} }
}
Write-Output "OK"`;
      pwsh(cmd, 20000);
    } catch { /* fall through to helpers cleanup */ }
  }
  // Scope by profile path in command line (NOT by process name).
  try {
    const cmd = `
$profile = ${psQuote(profileFull)};
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.CommandLine -and ($_.CommandLine -like "*$profile*") -and ($_.Name -eq 'msedgewebview2.exe')
} | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }`;
    pwsh(cmd, 20000);
  } catch { /* ignore */ }
  try { fs.rmSync(pidFile, { force: true }); } catch { /* ignore */ }
  return rec;
}

/**
 * Launch one isolated Quire instance and connect CDP.
 * @param {{exe:string,outDir:string,profile?:string,port?:number,files?:string[],tag?:string,timeoutMs?:number,allowExisting?:boolean}} opts
 */
export async function launchQuire(opts) {
  const exe = path.resolve(opts.exe);
  if (!fs.existsSync(exe)) throw new Error(`exe not found: ${exe}`);
  const outDir = path.resolve(opts.outDir);
  ensureDirs(outDir);
  if (!opts.allowExisting) assertNoOtherQuire();
  const port = opts.port ?? await freePort();
  const profile = resolveProfile(outDir, opts.profile, opts.tag || "case");
  const files = (opts.files || []).map((f) => path.resolve(f));
  for (const f of files) if (!fs.existsSync(f)) throw new Error(`sample not found: ${f}`);

  const env = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
  };
  const startedAt = new Date().toISOString();
  const proc = spawn(exe, files, { cwd: outDir, env, stdio: "ignore", windowsHide: true });
  const rec = { pid: proc.pid, exe, profile, port, files, startedAt };
  fs.writeFileSync(path.join(profile, "quire.pid"), JSON.stringify(rec, null, 2));

  let c;
  try {
    c = await connect(port, { timeoutMs: opts.timeoutMs ?? 25000 });
    // Ensure the target is the Tauri page of this instance.
    const targets = await c.targets();
    if (!targets.some((t) => t.type === "page" && t.url.startsWith("http"))) {
      throw new Error("Unexpected target list (no http page)");
    }
  } catch (e) {
    try { c?.close(); } catch { /* ignore */ }
    stopProfile(profile, exe);
    throw e;
  }

  const evalJS = (expression, awaitPromise = true) => c.evaluate(expression, awaitPromise);
  const get = (fn, ...args) => evalJS(`(${String(fn)})(...${JSON.stringify(args)})`);

  async function waitFor(expr, { timeout = 12000, interval = 80, label = expr } = {}) {
    return c.waitFor(expr, { timeout, interval, label });
  }
  async function waitForText(text, opts2 = {}) {
    return waitFor(
      `(() => [...document.querySelectorAll("button,a,[role=button],.tb-tab-main,.side-item,.side-page,.side-outline,.recent-main,.card-preview")].some(e => e.offsetParent !== null && (e.textContent||"").includes(${JSON.stringify(text)})))()`,
      opts2,
    );
  }
  async function screenshot(file) {
    await c.screenshot(file);
  }
  async function click(selector, idx = 0, waitMs = 120) {
    const r = await evalJS(`(() => { const els=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.offsetParent!==null); const el=els[${idx}]; if(!el) return "NOT_FOUND"; el.click(); return true; })()`);
    if (r === "NOT_FOUND") throw new Error(`click: not found ${selector}[${idx}]`);
    if (waitMs) await sleep(waitMs);
    return r;
  }
  async function mouseClick(selector, idx = 0, waitMs = 300) {
    const loc = await evalJS(`(() => { const els=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.offsetParent!==null); const el=els[${idx}]; if(!el) return null; const b=el.getBoundingClientRect(); return {x:b.left+b.width/2, y:b.top+b.height/2}; })()`);
    if (!loc) throw new Error(`mouseClick: not found ${selector}[${idx}]`);
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: loc.x, y: loc.y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
    if (waitMs) await sleep(waitMs);
    return loc;
  }
  async function key(k, { code, windowsVirtualKeyCode = 0, modifiers = 0, ctrl = false, shift = false, alt = false, meta = false } = {}) {
    let mod = modifiers;
    if (ctrl) mod |= 2;
    if (shift) mod |= 1;
    if (alt) mod |= 4;
    if (meta) mod |= 8;
    const base = { type: "keyDown", key: k, code: code || k, windowsVirtualKeyCode, modifiers: mod };
    await c.send("Input.dispatchKeyEvent", base);
    await c.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  }
  async function typeText(text) {
    await c.send("Input.insertText", { text });
  }
  async function metrics(w = 1320, h = 860, dpr = 1) {
    await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile: false, screenWidth: w, screenHeight: h });
    await sleep(400);
  }
  function clearMetrics() {
    return c.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  }
  async function close() {
    try { c.close(); } catch { /* ignore */ }
    stopProfile(profile, exe);
    await waitNoQuire(port, { timeoutMs: 6000 });
  }

  return {
    exe, profile, port, pid: proc.pid, proc, c,
    evalJS, get, waitFor, waitForText, screenshot, click, mouseClick, key, typeText, metrics, clearMetrics, close,
    send: (...a) => c.send(...a),
  };
}

export function summarizeResult(name, r, extra = {}) {
  return { name, ...extra, ...r };
}