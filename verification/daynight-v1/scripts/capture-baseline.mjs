// Baseline capture against the OLD 0.2.0 exe (static dark UI, no light theme).
//
// Flow:
//   1. start-quire.ps1 launches the old exe with an isolated profile + debug port
//      and the sample markdown passed as a CLI argument (cold open).
//   2. If the old build shows the onboarding (fresh profile), skip it via the
//      real "先逛逛" control.
//   3. Wait for the reader prose to render, capture baseline-reader.png.
//   4. Click the brand area back to home, wait for the recent list, capture
//      baseline-home.png.
//   5. Record PNG sizes, viewport, DPR and run metadata to logs/baseline-info.json.
//   6. stop-quire.ps1 stops ONLY the recorded PID; verify the process is gone.
//
// Usage:
//   node capture-baseline.mjs [--exe PATH] [--profile DIR] [--port 9341]
//        [--sample PATH] [--out-dir DIR] [--info JSON]
//
// Defaults point at builds/0.2.0-4b58c18/quire.exe and the daynight-v1 dirs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { connect, waitNoQuire, pngSize, repoRoot, sleep } from "./lib.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) {
    out[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv);
const exe = args.exe || path.join(repoRoot, "builds", "0.2.0-4b58c18", "quire.exe");
const profile = args.profile || path.join(repoRoot, "verification", "daynight-v1", "profiles", "baseline");
const port = Number(args.port || 9341);
const sample = args.sample || path.join(repoRoot, "verification", "daynight-v1", "samples", "图的遍历.md");
const outDir = args["out-dir"] || path.join(repoRoot, "verification", "daynight-v1", "screens");
const infoFile = args.info || path.join(repoRoot, "verification", "daynight-v1", "logs", "baseline-info.json");

const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const startPs1 = path.join(scriptDir, "start-quire.ps1");
const stopPs1 = path.join(scriptDir, "stop-quire.ps1");

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.dirname(infoFile), { recursive: true });

// Spawn the ps1 and wait for it to exit, then parse its last JSON stdout line.
// The GUI grandchild's stdout/stderr are redirected to profile-local logs by
// start-quire.ps1, so it does not hold this pipe open and the pwsh exits promptly.
function runPs1(script, psArgs) {
  return new Promise((resolve, reject) => {
    const ch = spawn("pwsh", ["-NoProfile", "-File", script, ...psArgs], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    ch.stdout.on("data", (d) => { out += d.toString(); });
    ch.stderr.on("data", (d) => { err += d.toString(); });
    ch.on("error", reject);
    ch.on("exit", (code) => {
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop();
      if (!line) return reject(new Error(`${path.basename(script)}: no stdout; exit ${code}: ${err.trim()}`));
      try {
        resolve(JSON.parse(line));
      } catch (e) {
        reject(new Error(`${path.basename(script)}: bad JSON "${line}": ${err.trim()}`));
      }
    });
  });
}

function pidAlive(pid) {
  const out = execFileSync(
    "pwsh",
    ["-NoProfile", "-Command", `[bool](Get-Process -Id ${pid} -ErrorAction SilentlyContinue)`],
    { encoding: "utf8" }
  ).trim();
  return /true/i.test(out);
}

function log(obj) {
  console.log(JSON.stringify(obj));
}

let started = null;
let c = null;
const info = {
  capturedAt: new Date().toISOString(),
  repoRoot,
  exe,
  profile,
  port,
  sample,
  onboardingSkipped: false,
  notes: [],
  screenshots: {},
  stop: null,
};

try {
  if (!fs.existsSync(exe)) throw new Error(`Old exe not found: ${exe}`);
  if (!fs.existsSync(sample)) throw new Error(`Sample not found: ${sample}`);

  // 1. Start the isolated instance.
  const tStart = Date.now();
  started = await runPs1(startPs1, ["-Exe", exe, "-ProfileDir", profile, "-Port", String(port), "-Files", sample]);
  info.started = started;
  log({ event: "started", ...started });

  c = await connect(port, { timeoutMs: 25000 });
  info.connectMs = Date.now() - tStart;

  // Wait until one of: onboarding / home / reader is mounted.
  await c.waitFor(
    `!!(document.querySelector('.ob-step') || document.querySelector('.home') || document.querySelector('.reader'))`,
    { timeout: 20000, label: "app ready" }
  );

  // 2. Skip onboarding if the old build shows it for a fresh profile.
  const onboarding = await c.evaluate(`!!document.querySelector('.ob-step')`);
  if (onboarding) {
    info.onboardingSkipped = true;
    log({ event: "onboarding-detected", action: "click 先逛逛" });
    await c.click("先逛逛");
    await c.waitFor(`!document.querySelector('.ob-step')`, { timeout: 8000, label: "onboarding dismissed" });
    await sleep(200);
  }

  // 3. Wait for reader prose. If the cold-start arg was swallowed by onboarding,
  //    forward-open the sample via a second instance (single-instance queue).
  let hasReader = await c.evaluate(`(() => { const r = document.querySelector('.reader.is-active') || document.querySelector('.reader'); const p = r?.querySelector('.prose, .plain-text'); return !!r && !!p && (p.innerText||'').trim().length > 20; })()`);
  if (!hasReader) {
    log({ event: "reader-not-active", action: "second-instance forward open" });
    const env = {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    };
    spawn(exe, [sample], { stdio: "ignore", cwd: repoRoot, env });
    await sleep(1200);
  }

  await c.waitFor(
    `(() => { const r = document.querySelector('.reader.is-active') || document.querySelector('.reader'); const p = r?.querySelector('.prose, .plain-text'); return !!r && !!p && (p.innerText||'').trim().length > 20; })()`,
    { timeout: 15000, label: "reader prose" }
  );
  await sleep(300);

  const viewport = await c.viewportInfo();
  info.viewport = viewport;
  info.theme = await c.getTheme();

  // 4. Reader baseline screenshot.
  const readerShot = path.join(outDir, "baseline-reader.png");
  await c.screenshot(readerShot);
  info.screenshots.reader = { file: readerShot, ...pngSize(readerShot) };
  log({ event: "reader-screenshot", file: readerShot, ...pngSize(readerShot), viewport });

  // 5. Back to home, wait for the recent list.
  await c.click(".tb-brand");
  await c.waitFor(`!!document.querySelector('.home')`, { timeout: 12000, label: "home" });
  await c.waitFor(
    `!!document.querySelector('.recent-row, .recent-empty')`,
    { timeout: 12000, label: "recent list" }
  );
  await sleep(300);

  const homeShot = path.join(outDir, "baseline-home.png");
  await c.screenshot(homeShot);
  info.screenshots.home = { file: homeShot, ...pngSize(homeShot) };
  log({ event: "home-screenshot", file: homeShot, ...pngSize(homeShot) });

  info.oldVersion = "0.2.0 static dark UI; no light theme — both baselines are dark.";
} finally {
  // 6. Stop only the recorded PID; clean up the CDP socket.
  try {
    if (c) c.close();
  } catch { /* ignore */ }
  if (started) {
    try {
      info.stop = await runPs1(stopPs1, ["-ProfileDir", profile]);
      log({ event: "stopped", ...info.stop });
    } catch (e) {
      info.stopError = String(e);
      log({ event: "stop-failed", error: String(e) });
    }
    const gone = await waitNoQuire(port, { timeoutMs: 8000 });
    info.debugSurfaceGone = gone;
    info.pidStillAlive = pidAlive(started.pid);
    // If the recorded PID is confirmed gone, clear any pid file the stop
    // script may have left behind (stale record; a live process is never touched).
    const pidFile = path.join(profile, "quire.pid");
    if (!info.pidStillAlive && fs.existsSync(pidFile)) {
      try { fs.unlinkSync(pidFile); } catch { /* ignore */ }
    }
    log({ event: "verify", pid: started.pid, gone: gone.gone, pidStillAlive: info.pidStillAlive });
  }
  fs.writeFileSync(infoFile, JSON.stringify(info, null, 2));
  log({ event: "info-written", file: infoFile });
}

if (info.pidStillAlive) {
  console.error("FAIL: recorded PID is still alive after stop.");
  process.exit(1);
}
if (Object.keys(info.screenshots).length < 2) {
  console.error("FAIL: expected 2 baseline screenshots, got " + Object.keys(info.screenshots).length);
  process.exit(1);
}
console.log("BASELINE_OK", JSON.stringify({ screenshots: info.screenshots, viewport: info.viewport }));
