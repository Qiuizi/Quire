// Four-state capture (light/dark × reader/home) for the NEW exe. Reserved for
// the round that ships the day/night theme; not required to run this round.
//
// Flow:
//   1. Connect to an already-running isolated instance (started with
//      start-quire.ps1), or pass --exe/--profile/--port and a sample so this
//      script can forward-open the sample through a second instance.
//   2. Ensure a 1320×860 viewport (CDP Browser.setWindowBounds, fallback to
//      window.resizeTo); any failure is recorded honestly.
//   3. Skip onboarding if present.
//   4. Wait for the reader prose; click the SECOND "小结" outline entry.
//   5. Toggle the real theme control (never touches DOM/localStorage directly):
//      light  -> reader-light.png; dark -> reader-dark.png.
//   6. Back to home: home-dark.png, then home-light.png.
//
// Selectors can be overridden with --selectors '<json>' or env QUIRE_SELECTORS,
// e.g. QUIRE_SELECTORS='{"themeToggle":".my-theme-btn"}'.
//
// Usage:
//   node capture-four.mjs --port 9342 [--exe PATH] [--profile DIR] [--sample PATH]
//        [--out-dir DIR] [--samples DIR] [--selectors JSON]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { connect, waitNoQuire, pngSize, repoRoot, sleep } from "./lib.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) out[argv[i].replace(/^--/, "")] = argv[i + 1];
  return out;
}

const args = parseArgs(process.argv);
const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const port = Number(args.port || 9342);
const outDir = args["out-dir"] || path.join(repoRoot, "verification", "daynight-v1", "screens");
const samplesDir = args.samples || path.join(repoRoot, "verification", "daynight-v1", "samples");
const sample = args.sample || path.join(samplesDir, "图的遍历.md");
const exe = args.exe || null;
const profile = args.profile || null;

const DEFAULTS = {
  brand: ".tb-brand",
  home: ".home",
  prose: ".prose",
  reader: ".reader.is-active, .reader",
  outlineItem: ".side-outline, .side-item, .side-page",
  themeToggle: "[data-testid=theme-toggle]",
  onboarding: ".ob-step",
  recentRow: ".recent-row, .recent-empty",
};
const selectorOverrides = {
  ...DEFAULTS,
  ...(process.env.QUIRE_SELECTORS ? JSON.parse(process.env.QUIRE_SELECTORS) : {}),
  ...(args.selectors ? JSON.parse(args.selectors) : {}),
};
const S = selectorOverrides;

fs.mkdirSync(outDir, { recursive: true });

function log(obj) {
  console.log(JSON.stringify({ t: new Date().toISOString(), ...obj }));
}

const info = {
  capturedAt: new Date().toISOString(),
  port,
  sample,
  selectors: S,
  viewport: null,
  resized: null,
  onboardingSkipped: false,
  screenshots: {},
  notes: [],
};

function themeExpr() {
  return `document.documentElement.dataset.theme || document.documentElement.style.colorScheme || null`;
}

async function clickThemeControl(c) {
  // Prefer the testid control; fall back to a visible control whose text /
  // aria-label / title mentions theme / light / dark. This is a real click.
  const expr = `(() => {
    const sel = ${JSON.stringify(S.themeToggle)};
    let el = document.querySelector(sel);
    if (!el || el.offsetParent === null) {
      const candidates = [...document.querySelectorAll('button, [role=button], a')].filter(b =>
        b.offsetParent !== null && /主题|theme|浅色|深色|light|dark/i.test(
          (b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || ''))
      );
      el = candidates[0] || null;
    }
    if (!el) return 'NOT_FOUND';
    el.click();
    return (el.getAttribute('aria-label') || el.title || el.textContent || '').trim().slice(0, 60);
  })()`;
  const res = await c.evaluate(expr);
  if (res === "NOT_FOUND") throw new Error("Theme control not found (override via --selectors themeToggle)");
  return res;
}

async function ensureTheme(c, target) {
  const before = await c.evaluate(themeExpr());
  if (before === target) return { before, after: before, toggled: false };
  const ctrl = await clickThemeControl(c);
  await c.waitFor(`${themeExpr()} === ${JSON.stringify(target)}`, { timeout: 8000, label: `theme ${target}` });
  return { before, after: target, toggled: true, control: ctrl };
}

const sleepStable = async (c) => {
  await sleep(250);
  const a = await c.evaluate(`document.querySelector(${JSON.stringify(S.reader)})?.querySelector('.content')?.scrollTop ?? 0`);
  await sleep(200);
  const b = await c.evaluate(`document.querySelector(${JSON.stringify(S.reader)})?.querySelector('.content')?.scrollTop ?? 0`);
  return a === b;
};

let c = null;
try {
  c = await connect(port, { timeoutMs: 25000 });
  log({ event: "connected", port });

  // 1. Viewport 1320×860.
  let vp = await c.viewportInfo();
  info.viewport = vp;
  if (vp.innerWidth !== 1320 || vp.innerHeight !== 860) {
    log({ event: "viewport-mismatch", viewport: vp, action: "resize to 1320x860" });
    let r;
    try {
      r = await c.setWindowBounds(1320, 860);
    } catch (e) {
      info.notes.push("resize failed: " + String(e));
      r = { method: "failed", ok: false, error: String(e) };
    }
    await sleep(500);
    info.resized = { before: vp, method: r.method, after: await c.viewportInfo() };
    log({ event: "resize", ...info.resized });
  }

  // 2. Onboarding skip.
  await c.waitFor(`!!(document.querySelector(${JSON.stringify(S.onboarding)}) || document.querySelector('.home') || document.querySelector(${JSON.stringify(S.reader)}))`, { timeout: 15000 });
  const ob = await c.evaluate(`!!document.querySelector(${JSON.stringify(S.onboarding)})`);
  if (ob) {
    info.onboardingSkipped = true;
    await c.click("先逛逛");
    await sleep(700);
    log({ event: "onboarding-skipped" });
  }

  // 3. Reader prose (forward-open via second instance if not already open).
  let hasReader = await c.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(S.reader)}); const p = r?.querySelector(${JSON.stringify(S.prose)}); return !!r && !!p && (p.innerText||'').trim().length > 20; })()`);
  if (!hasReader) {
    if (!exe || !profile) throw new Error("Reader not active and --exe/--profile not provided for forward-open");
    spawn(exe, [sample], {
      stdio: "ignore",
      cwd: repoRoot,
      env: {
        ...process.env,
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      },
    });
    log({ event: "second-instance forward open", sample });
  }
  await c.waitFor(
    `(() => { const r = document.querySelector(${JSON.stringify(S.reader)}); const p = r?.querySelector(${JSON.stringify(S.prose)}); return !!r && !!p && (p.innerText||'').trim().length > 20; })()`,
    { timeout: 15000, label: "reader prose" }
  );
  await sleep(300);

  // 4. Click the second "小结" outline entry.
  const outline = await c.evaluate(`(() => {
    const items = [...document.querySelectorAll(${JSON.stringify(S.outlineItem)})].filter(
      e => e.offsetParent !== null && (e.textContent || '').trim() === '小结');
    if (items.length < 2) return 'NOT_FOUND:' + items.length;
    items[1].click();
    return items.length;
  })()`);
  if (String(outline).startsWith("NOT_FOUND")) throw new Error(`Outline "小结" items: ${outline}`);
  await sleepStable(c);
  log({ event: "outline-second-xiaojie", count: outline });

  // 5. Reader light / dark.
  const light = await ensureTheme(c, "light");
  log({ event: "theme-light", ...light });
  const readerLight = path.join(outDir, "reader-light.png");
  await c.screenshot(readerLight);
  info.screenshots.readerLight = { file: readerLight, ...pngSize(readerLight) };

  const dark = await ensureTheme(c, "dark");
  log({ event: "theme-dark", ...dark });
  const readerDark = path.join(outDir, "reader-dark.png");
  await c.screenshot(readerDark);
  info.screenshots.readerDark = { file: readerDark, ...pngSize(readerDark) };

  // 6. Home: dark then light.
  await c.click(S.brand);
  await c.waitFor(`!!document.querySelector(${JSON.stringify(S.home)})`, { timeout: 12000 });
  await c.waitFor(`!!document.querySelector(${JSON.stringify(S.recentRow)})`, { timeout: 12000 });
  await sleep(300);

  const homeDark = path.join(outDir, "home-dark.png");
  await c.screenshot(homeDark);
  info.screenshots.homeDark = { file: homeDark, ...pngSize(homeDark) };

  await ensureTheme(c, "light");
  const homeLight = path.join(outDir, "home-light.png");
  await c.screenshot(homeLight);
  info.screenshots.homeLight = { file: homeLight, ...pngSize(homeLight) };

  info.viewport = await c.viewportInfo();
  log({ event: "done", screenshots: info.screenshots });
} finally {
  try { c?.close(); } catch { /* ignore */ }
  const outJson = path.join(repoRoot, "verification", "daynight-v1", "logs", "capture-four-info.json");
  fs.writeFileSync(outJson, JSON.stringify(info, null, 2));
  log({ event: "info-written", file: outJson });
}
