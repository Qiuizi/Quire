// U01 四图对照采集（新 exe，真实界面）：浅色首页 / 深色首页 / 浅色阅读页 / 深色阅读页
// 输出物理像素 1554×1012，与交付包 references/01–04 同尺寸（逻辑 1320×860，DPR≈1.1773）。
// 视觉夹具：固定样本为 verification/daynight-v1/samples 下的真实合成文件；仅用于看布局。

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { connect, pngSize, repoRoot, sleep } from "./lib.mjs";

const V = path.join(repoRoot, "verification", "daynight-v1");
const SAMPLES = path.join(V, "samples");
const SCREENS = path.join(V, "screens");
const PROFILE = path.join(V, "profiles", "u01shots");
const LOGS = path.join(V, "logs");
const EXE = path.join(repoRoot, "target", "release", "quire.exe");
const PORT = 9344;
const ARGS = process.argv.slice(2);
const argVal = (k, d) => { const i = ARGS.indexOf("--" + k); return i >= 0 ? ARGS[i + 1] : d; };
const DSF = Number(argVal("dsf", String(1554 / 1320)));
const PREFIX = argVal("prefix", "u01-");

fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

function start(files) {
  fs.mkdirSync(PROFILE, { recursive: true });
  const env = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: PROFILE,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  };
  const out = fs.openSync(path.join(PROFILE, "quire.out.log"), "a");
  const err = fs.openSync(path.join(PROFILE, "quire.err.log"), "a");
  const child = spawn(EXE, files, { detached: true, stdio: ["ignore", out, err], cwd: repoRoot, env });
  child.unref();
  fs.writeFileSync(
    path.join(PROFILE, "quire.pid"),
    JSON.stringify({ pid: child.pid, exe: EXE, profile: PROFILE, port: PORT, startedAt: new Date().toISOString(), files }),
    "utf8",
  );
  return child.pid;
}
function stop() {
  spawnSync("pwsh", ["-NoProfile", "-File", path.join(V, "scripts", "stop-quire.ps1"), "-ProfileDir", PROFILE], { encoding: "utf8" });
  sleep(900);
}

const info = { at: new Date().toISOString(), exe: EXE, profile: PROFILE, port: PORT, logical: "1320x860", physical: "1554x1012", shots: {}, notes: [] };
let c = null;

const q = async (expr) => c.evaluate(expr);
const sleep2 = (ms) => sleep(ms);

try {
  start([path.join(SAMPLES, "图的遍历.md")]);
  c = await connect(PORT, { timeoutMs: 30000 });
  await c.waitFor(`(() => { const p = document.querySelector('.reader.is-active .prose'); return !!p && (p.innerText || '').trim().length > 100; })()`, { timeout: 20000, label: "prose" });
  await sleep2(1200);

  // 固定物理尺寸 1554×1012（逻辑 1320×860）
  await c.send("Emulation.setDeviceMetricsOverride", {
    width: 1320,
    height: 860,
    deviceScaleFactor: DSF,
    mobile: false,
    screenWidth: 1320,
    screenHeight: 860,
  });
  await sleep2(900);
  info.viewport = await q(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollTop: document.querySelector('.reader.is-active .content')?.scrollTop })`);

  async function ensureTheme(target) {
    for (let i = 0; i < 3; i++) {
      const cur = await q(`document.documentElement.dataset.theme`);
      if (cur === target) return;
      await c.click(".reader.is-active [data-testid=aa-toggle]");
      await sleep2(350);
      await q(`(() => { const seg = document.querySelector('.reader.is-active [data-testid=theme-seg]'); const b = [...seg.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(target === "dark" ? "深色" : "浅色")}); b?.click(); })()`);
      await sleep2(350);
      await c.key("Escape", { windowsVirtualKeyCode: 27 });
      await sleep2(350);
    }
  }
  async function shot(name) {
    const file = path.join(SCREENS, name);
    await c.screenshot(file);
    const sz = pngSize(file);
    info.shots[name] = sz;
    console.log(name, JSON.stringify(sz));
  }

  // 阅读页浅色 / 深色
  await ensureTheme("light");
  await q(`document.querySelector('.reader.is-active .content').scrollTop = 0`);
  await sleep2(500);
  info.readerThemeLight = await q(`({ theme: document.documentElement.dataset.theme, crumb: document.querySelector('.reader.is-active .doc-crumb')?.innerText.replace(/\\s+/g,' ').trim(), outline: [...document.querySelectorAll('.reader.is-active .side-outline')].map(e => e.textContent.trim()) })`);
  await shot(PREFIX + "reader-light.png");
  await ensureTheme("dark");
  await sleep2(450);
  info.readerThemeDark = await q(`document.documentElement.dataset.theme`);
  await shot(PREFIX + "reader-dark.png");
  await ensureTheme("light");
  await sleep2(300);

  // 打开其余 7 份样本，最后回到 图的遍历.md（使首页 3 张续读卡为 MD/PDF/MD）
  const others = ["club.docx", "club.pptx", "club.xlsx", "slides.pdf", "utf-8.txt", "appendix.pdf", "walk.md", "图的遍历.md"];
  for (const name of others) {
    spawn(EXE, [path.join(SAMPLES, name)], {
      stdio: "ignore",
      cwd: repoRoot,
      env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: PROFILE, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
    });
    await c.waitFor(`(() => { const a = document.querySelector('.tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(name)}; })()`, { timeout: 20000, label: "tab " + name });
    await sleep2(name.endsWith(".md") ? 1500 : 1400);
  }
  await sleep2(1200);
  await c.click(".reader.is-active .side-brand");
  await c.waitFor(`!!document.querySelector('.home')`, { timeout: 10000, label: "home" });
  await sleep2(1400);
  info.home = await q(`(() => ({ theme: document.documentElement.dataset.theme, cards: [...document.querySelectorAll('.continue-card .cc-name')].map(e => e.textContent.trim()), rows: [...document.querySelectorAll('.recent-row .recent-name')].map(e => e.textContent.trim()), recentLen: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').length, cardImgs: [...document.querySelectorAll('.continue-card .cc-preview')].map(e => e.querySelector('img') ? 'img' : (e.firstElementChild?.className || '')) }))()`);
  console.log("home", JSON.stringify(info.home));
  await shot(PREFIX + "home-light.png");
  await c.click("[data-testid=theme-toggle]");
  await sleep2(700);
  info.homeDarkTheme = await q(`document.documentElement.dataset.theme`);
  await shot(PREFIX + "home-dark.png");

  await c.send("Emulation.clearDeviceMetricsOverride");
  await q(`document.documentElement.dataset.theme`); // no-op; keep session alive
} catch (e) {
  info.error = String(e && e.stack ? e.stack : e);
  console.error("ERR", info.error);
} finally {
  try { c?.close(); } catch {}
  stop();
  fs.writeFileSync(path.join(LOGS, PREFIX + "info.json"), JSON.stringify(info, null, 2), "utf8");
}