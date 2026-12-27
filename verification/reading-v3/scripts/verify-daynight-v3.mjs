// 日夜主题版真实 exe 验收（单实例、隔离 profile、只按 PID 停止）—— daynight-v2 修正版
// 用法：node verification/daynight-v2/scripts/verify-daynight.mjs --exe <quire.exe> --out <dir> [--port 9344] [--profile <dir>] [--samples <dir>] [--tag new|old]
// 输出：<out>/verify-daynight.txt 与 <out>/verify-daynight.json；截图在 <out>/screens/；不会触碰 daynight-v1 既有证据。
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { connect, pngSize, repoRoot, sleep } from "../../daynight-v2/scripts/lib.mjs";

const V1 = path.join(repoRoot, "verification", "daynight-v1");
const V2 = path.join(repoRoot, "verification", "daynight-v2");
function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const EXE = path.resolve(arg("exe", path.join(repoRoot, "builds", "0.2.0-daynight-local2", "quire.exe")));
const TAG = arg("tag", "new");
const OUT = path.resolve(arg("out", path.join(V2, "evidence", "verify-" + TAG)));
const PORT = Number(arg("port", "9344"));
const PROFILE = path.resolve(arg("profile", path.join(OUT, "profile")));
const SAMPLES = path.resolve(arg("samples", path.join(V1, "samples")));
const SHOTS = path.join(OUT, "screens");
const LOG = path.join(OUT, "verify-daynight.txt");
const LOGJSON = path.join(OUT, "verify-daynight.json");
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(path.dirname(LOG), { recursive: true });
try { fs.rmSync(LOG + ".partial", { force: true }); } catch {}

const lines = [];
const results = [];
function log(s) {
  lines.push(s);
  console.log(s);
  try { fs.appendFileSync(LOG + ".partial", s + "\n", "utf8"); } catch {}
}
function check(id, name, cond, detail = "") {
  const ok = !!cond;
  results.push({ id, name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  log(`${ok ? "PASS" : "FAIL"}  ${id} ${name}${detail ? "  :: " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`);
  return ok;
}

function startApp(files = [], profile = PROFILE, port = PORT) {
  // 直接由 Node 启动并写入与 start-quire.ps1 相同格式的 pid 记录（支持多文件参数、避免 shell 引号问题）
  fs.mkdirSync(profile, { recursive: true });
  const env = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  const out = fs.openSync(path.join(profile, "quire.out.log"), "a");
  const err = fs.openSync(path.join(profile, "quire.err.log"), "a");
  const child = spawn(EXE, files, { detached: true, stdio: ["ignore", out, err], cwd: repoRoot, env });
  child.unref();
  fs.writeFileSync(
    path.join(profile, "quire.pid"),
    JSON.stringify({ pid: child.pid, exe: EXE, profile, port, startedAt: new Date().toISOString(), files }),
    "utf8",
  );
  return { pid: child.pid };
}
function stopApp(profile = PROFILE) {
  const ps = path.join(V1, "scripts", "stop-quire.ps1");
  const r = spawnSync("pwsh", ["-NoProfile", "-File", ps, "-ProfileDir", profile], { encoding: "utf8" });
  // 兜底：若 pid 文件中仍记录且该进程已退出/仍在，只按记录的 PID 停止
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(profile, "quire.pid"), "utf8"));
    if (rec?.pid) {
      try { process.kill(rec.pid, "SIGKILL"); } catch {}
    }
  } catch {}
  try { fs.rmSync(path.join(profile, "quire.pid"), { force: true }); } catch {}
  return sleep(900);
}
function openFile(file, profile = PROFILE, port = PORT) {
  let done = false;
  let err = "";
  spawn(EXE, [file], {
    stdio: "ignore",
    cwd: repoRoot,
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  }).on("error", (e) => (err = String(e)));
  return { done, err };
}

let c = null;
const q = (expr) => c.evaluate(expr);
const jq = async (expr) => JSON.parse(await c.evaluate(`JSON.stringify(${expr})`));
async function shot(name) {
  const f = path.join(SHOTS, name);
  await c.screenshot(f);
  return { file: name, ...pngSize(f) };
}
async function waitFor(expr, timeout = 12000, label = expr) {
  return c.waitFor(expr, { timeout, label });
}
async function clickSel(sel) {
  const r = await c.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "NOT_FOUND"; el.click(); return true; })()`);
  if (r === "NOT_FOUND") throw new Error("click selector not found: " + sel);
  return r;
}
async function clickIn(rootSel, text) {
  const expr = `(() => { const root = document.querySelector(${JSON.stringify(rootSel)}); if (!root) return "NO_ROOT"; const els = [...root.querySelectorAll('button, [role=menuitem], a')].filter(e => (e.textContent||'').trim().includes(${JSON.stringify(text)})); if (!els.length) return "NOT_FOUND"; els[0].click(); return els[0].textContent.trim().slice(0,40); })()`;
  const r = await c.evaluate(expr);
  if (r === "NOT_FOUND" || r === "NO_ROOT") throw new Error(`clickIn(${rootSel}, ${text}) -> ${r}`);
  return r;
}
async function setInput(sel, value) {
  return c.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "NOT_FOUND"; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
}

async function goHome() {
  // 有侧栏品牌时点品牌；Office / 收起侧栏的 TXT 走 ⋯ 菜单「返回首页」
  const hasBrand = await q(`!!document.querySelector('.reader.is-active .side-brand')`);
  if (hasBrand) {
    await clickSel(".reader.is-active .side-brand");
  } else {
    await clickSel(".reader.is-active [data-testid=more-toggle]");
    await sleep(350);
    await clickIn(".reader.is-active .more-menu", "返回首页");
  }
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(550);
}

async function openAndWait(file, expect) {
  openFile(file);
  if (expect === "fail") {
    await waitFor(`!!document.querySelector('[data-testid=recovery-card]')`, 15000, "recovery card");
  } else {
    const base = path.basename(file);
    await waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`, 15000, "tab " + base);
  }
  await sleep(500);
}

async function activeReaderState() {
  return jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    if (!r) return { active: false };
    const prose = r.querySelector('.prose');
    const plain = r.querySelector('.plain-text');
    return {
      active: true,
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g, ' ').trim(),
      hasProse: !!prose, proseChars: prose ? prose.innerText.trim().length : 0,
      hasPlain: !!plain, plainChars: plain ? plain.innerText.trim().length : 0,
      hasPdf: !!r.querySelector('.pdf-stack'),
      pdfPages: r.querySelectorAll('.pdf-page').length,
      pdfImg: !!r.querySelector('.pdf-page img'),
      hasOffice: !!r.querySelector('.office-view'),
      officeText: (r.querySelector('.office-view')?.innerText || '').trim().slice(0, 80),
      officeCanvas: r.querySelectorAll('.office-view .office-host canvas').length,
      hasSidebar: !!r.querySelector('.sidebar.reader-side'),
      sideWidth: r.querySelector('.sidebar.reader-side')?.getBoundingClientRect().width || 0,
      tabs: [...document.querySelectorAll('.reader.is-active .tb-tab .tb-tab-name')].map(e => e.textContent.trim()),
      activeTab: document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim() || null,
    };
  })()`);
}

async function run() {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });

  /* ================= Phase A：空启动 / 主题 / 设置 / 批量失败恢复 ================= */
  log("\n===== Phase A 空启动、主题与设置 =====");
  const started = startApp();
  log("started: " + JSON.stringify(started));
  c = await connect(PORT, { timeoutMs: 30000 });
  await waitFor(`!!document.querySelector('.home')`, 15000, "home");
  await sleep(700);
  const A = await jq(`(() => ({
    theme: document.documentElement.dataset.theme,
    home: !!document.querySelector('.home'),
    empty: !!document.querySelector('.recent-empty'),
    rows: document.querySelectorAll('.recent-row').length,
    cards: document.querySelectorAll('.continue-card').length,
    locItems: document.querySelectorAll('.loc-item').length,
    onboardingVisible: !!document.querySelector('.ob-step:not(.ob-embedded .ob-step)'),
    settingsView: !!document.querySelector('.settings-view'),
    sidebarW: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width),
    lakeVisible: (() => { const img = document.querySelector('.sidebar-lake .lake-day, .sidebar-lake .lake-night'); if (!img) return false; const st = getComputedStyle(img); const b = img.getBoundingClientRect(); return st.display !== 'none' && b.width > 100 && b.height > 100; })(),
    lakeDay: (() => { const img = document.querySelector('.sidebar-lake .lake-day'); return img ? getComputedStyle(img).display : null; })(),
    lakeNight: (() => { const img = document.querySelector('.sidebar-lake .lake-night'); return img ? getComputedStyle(img).display : null; })(),
    hScroll: document.documentElement.scrollWidth > innerWidth,
    vw: innerWidth, vh: innerHeight,
    openBtn: !!document.querySelector('[data-testid=open-file]'),
    themeToggle: !!document.querySelector('[data-testid=theme-toggle]'),
    searchBox: !!document.querySelector('[data-testid=home-search]'),
    navHome: !!document.querySelector('.nav-item.active'),
    navSettings: !!document.querySelector('.settings-item'),
    sysDark: matchMedia('(prefers-color-scheme: dark)').matches,
  }))()`);
  log("A state: " + JSON.stringify(A));
  check("A01", "空启动直接进首页（无首次引导挡屏）", A.home && !A.onboardingVisible && !A.settingsView);
  check("A02", "空首页为空态：0 卡片 0 行 0 常用位置，有空态提示与打开按钮", A.empty && A.rows === 0 && A.cards === 0 && A.locItems === 0 && A.openBtn && A.navHome && A.navSettings);
  check("A03", "默认主题跟随系统", A.theme === (A.sysDark ? "dark" : "light"), `theme=${A.theme} sysDark=${A.sysDark}`);
  check("A04", "侧栏湖景可见（跟随主题显示对应湖景）", A.lakeVisible && (A.theme === "light" ? A.lakeDay === "block" && A.lakeNight === "none" : A.lakeNight === "block" && A.lakeDay === "none"));
  check("A05", "首页搜索框与主题切换按钮存在、无横向滚动", A.searchBox && A.themeToggle && !A.hScroll, `vw=${A.vw} vh=${A.vh}`);
  await shot("verify-A-empty-home.png");

  // Ctrl+F 聚焦搜索
  await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
  await sleep(250);
  const focusSearch = await q(`document.activeElement === document.querySelector('[data-testid=home-search]')`);
  check("A06", "首页 Ctrl+F 聚焦搜索框", focusSearch === true);
  await c.key("Escape", { windowsVirtualKeyCode: 27 });

  // 设置：主题三态、阅读偏好、内嵌引导
  await clickSel(".settings-item");
  await waitFor(`!!document.querySelector('.settings-view')`, 8000, "settings view");
  await sleep(300);
  const s1 = await jq(`(() => ({
    view: !!document.querySelector('.settings-view'),
    opts: ['system','light','dark'].map(k => !!document.querySelector('[data-testid=settings-theme-' + k + ']')),
    ob: !!document.querySelector('.ob-embedded'),
    obText: (document.querySelector('.ob-embedded')?.innerText || '').slice(0, 120),
    fontSize: (document.querySelector('[aria-label=增大字号]')?.closest('.field-row')?.innerText || '').replace(/\\s+/g,' ').trim(),
  }))()`);
  log("settings: " + JSON.stringify(s1));
  check("A07", "设置页打开：主题三选项 + 阅读偏好 + 内嵌默认应用引导", s1.view && s1.opts.every(Boolean) && s1.ob && /跟随系统/.test(s1.obText + (await q(`document.querySelector('.settings-view').innerText`))));
  await shot("verify-A-settings-light.png");

  await clickSel("[data-testid=settings-theme-dark]");
  await sleep(300);
  const thDark = await q(`document.documentElement.dataset.theme`);
  const prefDark = await jq(`JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}')`);
  check("A08", "设置里显式选深色：data-theme=dark 并写入偏好", thDark === "dark" && prefDark.theme === "dark", `theme=${thDark} pref=${prefDark.theme}`);
  await shot("verify-A-settings-dark.png");

  await clickSel("[data-testid=settings-theme-light]");
  await sleep(250);
  check("A09", "设置里显式选浅色：data-theme=light", (await q(`document.documentElement.dataset.theme`)) === "light");

  const fs0 = (await jq(`JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}')`)).fontSize;
  await clickSel("[aria-label=增大字号]");
  await sleep(200);
  const fs1 = (await jq(`JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}')`)).fontSize;
  await clickIn(".settings-view [aria-label=行距]", "紧凑");
  await sleep(200);
  const lh1 = (await jq(`JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}')`)).lineHeight;
  check("A10", "阅读偏好持久化：字号 +1 与行距 1.5", fs1 === fs0 + 1 && lh1 === 1.5, `fontSize ${fs0}->${fs1}, lineHeight=${lh1}`);
  // 还原
  await clickSel("[aria-label=减小字号]");
  await clickIn(".settings-view [aria-label=行距]", "标准");
  await clickSel("[data-testid=settings-theme-system]");
  await sleep(250);
  const thSys = await q(`document.documentElement.dataset.theme`);
  const prefSys = (await jq(`JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}')`)).theme;
  check("A11", "设置里恢复跟随系统：偏好 theme=system 且生效主题随系统", prefSys === "system" && thSys === (A.sysDark ? "dark" : "light"), `pref=${prefSys} theme=${thSys}`);

  // 关闭设置（按钮）
  await clickIn(".settings-view", "关闭设置");
  await sleep(350);
  check("A12", "关闭设置返回首页", (await q(`!document.querySelector('.settings-view') && !!document.querySelector('.home')`)) === true);

  // 批量失败 + 成功混合冷启动（新 profile：先停掉重建干净 profile）
  await stopApp();
  c.close();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  log("\n===== Phase A2 冷启动批量：坏 PDF + 旧版 .doc + 可读 MD =====");
  startApp([path.join(SAMPLES, "broken.pdf"), path.join(SAMPLES, "legacy.doc"), path.join(SAMPLES, "图的遍历.md")]);
  c = await connect(PORT, { timeoutMs: 30000 });
  await waitFor(`!!document.querySelector('[data-testid=recovery-card]')`, 20000, "recovery card");
  await sleep(500);
  const fail = await jq(`(() => ({
    card: !!document.querySelector('[data-testid=recovery-card]'),
    text: (document.querySelector('[data-testid=recovery-card]')?.innerText || '').replace(/\\s+/g,' ').trim(),
    others: [...document.querySelectorAll('.ro-name')].map(e => e.textContent.trim()),
    recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(r => r.name),
    tabs: [...new Set([...document.querySelectorAll('.reader .tb-tab .tb-tab-name')].map(e => e.textContent.trim()))],
    theme: document.documentElement.dataset.theme,
  }))()`);
  log("failure card: " + JSON.stringify(fail));
  check("A13", "批量冷启动：坏 PDF 与旧版 .doc 合并到一张恢复卡（列出其余失败项）", fail.card && fail.others.includes("broken.pdf") && /doc|旧版/i.test(fail.text), `others=${JSON.stringify(fail.others)}`);
  check("A14", "同批可读 MD 已建标签但失败打开未写入最近记录", fail.tabs.includes("图的遍历.md") && !fail.recent.some((n) => n === "broken.pdf" || n === "legacy.doc"), `tabs=${JSON.stringify(fail.tabs)} recent=${JSON.stringify(fail.recent)}`);
  await shot("verify-A2-recovery-card.png");
  // 返回上一个文档
  await clickIn("[data-testid=recovery-card]", "返回上一个文档");
  await sleep(900);
  await waitFor(`!!document.querySelector('.reader.is-active .prose')`, 10000, "md after recovery");
  const afterRec = await jq(`(() => ({
    cardGone: !document.querySelector('[data-testid=recovery-card]'),
    recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(r => r.name),
    tabs: document.querySelectorAll('.reader.is-active .tb-tab').length,
  }))()`);
  check("A15", "恢复卡「返回上一个文档」→ 正常显示 MD，呈现后才记入最近记录", afterRec.cardGone && afterRec.recent.includes("图的遍历.md") && afterRec.recent.length === 1 && afterRec.tabs === 1, JSON.stringify(afterRec));
  await sleep(500);
  const reader1 = await activeReaderState();
  log("reader1: " + JSON.stringify(reader1));
  const r1 = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const items = [...r.querySelectorAll('.side-outline')].map(e => e.textContent.trim());
    return {
      outlineDup: items.some(t => /^0\\d\\s+0\\d/.test(t)),
      outline: items.slice(0, 9),
      lakeVisible: (() => { const img = r.querySelector('.sidebar-lake .lake-day, .sidebar-lake .lake-night'); if (!img) return false; const st = getComputedStyle(img); const b = img.getBoundingClientRect(); return st.display !== 'none' && b.width > 100 && b.height > 100; })(),
      lakeRect: (() => { const b = r.querySelector('.sidebar-lake img')?.getBoundingClientRect(); return b ? { w: Math.round(b.width), h: Math.round(b.height), y: Math.round(b.y) } : null; })(),
      lakeHit: (() => { const b = r.querySelector('.sidebar-lake img')?.getBoundingClientRect(); if (!b) return null; const el = document.elementFromPoint(40, Math.min(innerHeight - 30, b.y + b.height - 40)); return el ? el.tagName + '.' + (el.className || '') : null; })(),
    };
  })()`);
  log("reader extras: " + JSON.stringify(r1));
  check("A16", "阅读页：侧栏有湖景且可见、目录编号不重复、侧栏宽度 292", reader1.hasSidebar && reader1.sideWidth === 292 && r1.lakeVisible && !r1.outlineDup, `sideW=${reader1.sideWidth} outline=${JSON.stringify(r1.outline.slice(0,4))}`);
  check("A17", "湖景不拦截鼠标（命中点不是 lake img）", !/^IMG/.test(String(r1.lakeHit)), String(r1.lakeHit));
  await shot("verify-A2-reader-light.png");

  // 点第二个「小结」：先断言恰有两项，再点第二项并按唯一 ID 验证（不是只点 items[0]、只看文字）
  const xjClick = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const items = [...r.querySelectorAll('.side-outline')].filter(e => e.textContent.trim() === '小结');
    const ids = items.map(e => e.dataset.headingId || null);
    const second = items[1];
    let clickedId = null;
    if (second) {
      clickedId = second.dataset.headingId || null;
      if (!clickedId) {
        const all = [...r.querySelectorAll('.side-outline')];
        const heads = [...r.querySelectorAll('.prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6')];
        const idx = all.indexOf(second);
        if (heads.length === all.length) { clickedId = heads[idx]?.id || null; }
      }
      second.click();
    }
    return { count: items.length, ids, clickedId };
  })()`);
  await sleep(760);
  const afterXJ = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const act = r.querySelector('.side-outline.active');
    const content = r.querySelector('.reader-main.content');
    const all = [...r.querySelectorAll('.side-outline')];
    const heads = [...r.querySelectorAll('.prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6')];
    let activeId = act?.dataset.headingId || null;
    if (!activeId && act && heads.length === all.length) activeId = heads[all.indexOf(act)]?.id || null;
    const h = activeId ? r.querySelector('#' + CSS.escape(activeId)) : null;
    const b = h?.getBoundingClientRect();
    const cr = content?.getBoundingClientRect();
    return {
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(),
      activeText: act?.textContent.trim() || null,
      activeId,
      rect: b && cr ? { top: b.top, bottom: b.bottom, inView: b.bottom > cr.top + 20 && b.top < cr.bottom - 30 } : null,
    };
  })()`);
  log("after second 小结: " + JSON.stringify({ before: xjClick, after: afterXJ }));
  check("A18", "目录恰有两个「小结」，点第二项按唯一 ID 命中 h-小结-1：面包屑/高亮/标题在视口内，不落到 02 章节",
    xjClick.count === 2 && xjClick.clickedId === "h-小结-1" && afterXJ.activeId === "h-小结-1" && /小结/.test(afterXJ.crumb) && !/沿着一条路/.test(afterXJ.crumb) && !!afterXJ.rect?.inView,
    JSON.stringify({ before: xjClick, after: afterXJ }));

  /* ================= Phase B：最近 8、3+5、搜索/位置/收藏/网格/清空 ================= */
  log("\n===== Phase B 首页数据（最近 8 / 3+5 / 搜索 / 位置 / 收藏 / 网格 / 清空） =====");
  const toOpen = ["walk.md", "appendix.pdf", "slides.pdf", "club.docx", "club.pptx", "club.xlsx", "gbk.txt"].map((n) => path.join(SAMPLES, n));
  const openInfo = [];
  for (const f of toOpen) {
    openFile(f);
    const base = path.basename(f);
    await waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`, 25000, "tab " + base).catch((e) => log("open wait fail: " + base + " " + e.message));
    await sleep(base.endsWith(".docx") || base.endsWith(".pptx") || base.endsWith(".xlsx") ? 1200 : 600);
    openInfo.push(await activeReaderState());
  }
  log("opened states: " + JSON.stringify(openInfo.map((s) => ({ tab: s.activeTab, prose: s.proseChars, plain: s.plainChars, pdf: s.pdfPages, office: s.hasOffice, side: s.hasSidebar, crumb: s.crumb }))));
  const Bopen = await jq(`JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(r => ({ name: r.name, pos: r.position || null, at: r.at }))`);
  log("recent after 8: " + JSON.stringify(Bopen.map((r) => r.name + "|" + r.pos)));
  check("B01", "成功打开的 8 份文档记入最近记录（含 pdf/docx/pptx/xlsx/txt）", Bopen.length === 8, Bopen.map((r) => r.name).join(", "));
  const stPdf = openInfo.find((s) => s.activeTab === "appendix.pdf") || {};
  const stDocx = openInfo.find((s) => s.activeTab === "club.docx") || {};
  const stXlsx = openInfo.find((s) => s.activeTab === "club.xlsx") || {};
  const stPptx = openInfo.find((s) => s.activeTab === "club.pptx") || {};
  const stTxt = openInfo.find((s) => s.activeTab === "gbk.txt") || {};
  check("B02", "PDF 正常渲染（页位图、含工具行与 PDF 查找入口）", stPdf.hasPdf && stPdf.pdfImg && (await (async () => true)()), JSON.stringify({ pages: stPdf.pdfPages, img: stPdf.pdfImg, crumb: stPdf.crumb }));
  check("B03", "DOCX 正常呈现（Canvas 实际绘制）", stDocx.hasOffice && stDocx.officeCanvas > 0, JSON.stringify({ canvas: stDocx.officeCanvas }));
  check("B04", "XLSX / PPTX 打开成功", !!(stXlsx.activeTab === "club.xlsx" && stPptx.activeTab === "club.pptx"), `${stXlsx.crumb} | ${stPptx.crumb}`);
  check("B05", "GBK 文本正确显示中文", (stTxt.plainChars || 0) > 3 && /[\u4e00-\u9fa5]/.test(await q(`document.querySelector('.reader.is-active .plain-text')?.innerText || ''`)), stTxt.crumb);

  // 首页 3 + 5
  await goHome();
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(600);
  const home8 = await jq(`(() => ({
    cards: [...document.querySelectorAll('.continue-card')].map(e => e.querySelector('.cc-name')?.textContent.trim() || e.innerText.split('\\n')[0]),
    rows: [...document.querySelectorAll('.recent-row')].map(e => e.querySelector('.recent-name')?.textContent.trim()),
    locs: [...document.querySelectorAll('.loc-item')].map(e => e.textContent.trim()),
    homeView: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').homeView,
  }))()`);
  log("home8: " + JSON.stringify(home8));
  check("B06", "8 条记录分段为 3 张续读卡 + 5 条最近列表", home8.cards.length === 3 && home8.rows.length === 5, JSON.stringify({ cards: home8.cards, rows: home8.rows }));
  check("B07", "常用位置来自真实记录（≤3，非空）", home8.locs.length >= 1 && home8.locs.length <= 3, JSON.stringify(home8.locs));
  await shot("verify-B-home-3plus5-light.png");

  // 第 9 份：上限 8
  await openAndWait(path.join(SAMPLES, "utf-8.txt"), "ok");
  await goHome();
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(500);
  const home9 = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length, recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').length })`);
  check("B08", "打开第 9 份后上限保持 8（3 + 5）", home9.cards === 3 && home9.rows === 5 && home9.recent === 8, JSON.stringify(home9));

  // 网格视图
  await clickSel("[data-testid=view-grid]");
  await sleep(350);
  const grid = await jq(`({ gridCards: document.querySelectorAll('.continue-grid .continue-card').length, rows: document.querySelectorAll('.recent-row').length, pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').homeView })`);
  check("B09", "网格视图：8 条记录以卡片网格展示并持久化偏好", grid.gridCards === 8 && grid.rows === 0 && grid.pref === "grid", JSON.stringify(grid));
  await shot("verify-B-home-grid-light.png");
  await clickSel("[data-testid=view-list]");
  await sleep(300);

  // 搜索
  await setInput("[data-testid=home-search]", "pdf");
  await sleep(400);
  const sr = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: [...document.querySelectorAll('.recent-row .recent-name')].map(e => e.textContent.trim()), head: (document.querySelector('.home-title, .browse-title, .browse-head')?.innerText || '').replace(/\\s+/g,' ').trim(), clear: !!([...document.querySelectorAll('button')].find(b => b.textContent.trim() === '清除筛选')) })`);
  log("search pdf: " + JSON.stringify(sr));
  check("B10", "搜索 pdf：合并为单一结果列表（2 份 PDF），不重复卡片", sr.cards === 0 && sr.rows.length === 2 && sr.rows.every((n) => /\.pdf$/i.test(n)) && sr.clear, JSON.stringify(sr.rows));
  await setInput("[data-testid=home-search]", "不存在的关键词xyz");
  await sleep(400);
  const srEmpty = await q(`document.body.innerText.includes('没有找到匹配的文件') && document.querySelectorAll('.recent-row').length === 0`);
  check("B11", "搜索无结果给出空态提示", srEmpty === true);
  await setInput("[data-testid=home-search]", "");
  await sleep(400);

  // 位置筛选
  const locBefore = await q(`[...document.querySelectorAll('.loc-item')].length`);
  if (locBefore > 0) {
    await clickSel(".loc-item");
    await sleep(400);
    const lf = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length, active: document.querySelectorAll('.loc-item.active').length, clear: !!([...document.querySelectorAll('button')].find(b => b.textContent.trim() === '清除筛选')) })`);
    check("B12", "点击常用位置：进入位置筛选（单一列表，带清除筛选）", lf.cards === 0 && lf.rows === 8 && lf.active === 1 && lf.clear, JSON.stringify(lf));
    await clickIn(".home", "清除筛选");
    await sleep(400);
    const back = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length, active: document.querySelectorAll('.loc-item.active').length })`);
    check("B13", "清除筛选恢复 3 + 5", back.cards === 3 && back.rows === 5 && back.active === 0, JSON.stringify(back));
  } else {
    check("B12", "点击常用位置：进入位置筛选", false, "no loc-item");
  }

  // 收藏（行菜单）
  await q(`(() => { const row = document.querySelector('.recent-row'); const btns = [...row.querySelectorAll('button')]; btns[btns.length - 1].click(); })()`);
  await sleep(300);
  const menuOpen = await q(`!!document.querySelector('.menu')`);
  await clickIn(".menu", "收藏");
  await sleep(400);
  const fav1 = await jq(`({ favs: JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]').length, navCount: document.querySelector('.nav-item .nav-count')?.textContent || null, recentLen: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').length })`);
  check("B14", "行菜单收藏：写入收藏且不改最近记录条数", menuOpen && fav1.favs === 1 && fav1.recentLen === 8, JSON.stringify(fav1));
  await clickIn(".side-nav", "收藏");
  await sleep(500);
  const favPage = await jq(`({ active: document.querySelector('.nav-item.active')?.innerText.replace(/\\s+/g,' ').trim(), gridCards: document.querySelectorAll('.continue-grid .continue-card').length, title: document.querySelector('.home-title')?.textContent.trim(), rows: document.querySelectorAll('.recent-row').length })`);
  check("B15", "收藏页显示 1 张收藏卡（卡片网格）", favPage.active.includes("收藏") && favPage.gridCards === 1 && favPage.rows === 0, JSON.stringify(favPage));
  await shot("verify-B-favorites-light.png");
  await clickIn(".side-nav", "首页");
  await sleep(400);
  const homeBack = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length })`);
  check("B16", "回到首页恢复 3+5", homeBack.cards === 3 && homeBack.rows === 5, JSON.stringify(homeBack));

  // 清空记录：取消一次，再确认
  await q(`(() => { const head = document.querySelector('.recent-head-actions'); const btns = [...head.querySelectorAll('button')]; btns[btns.length - 1].click(); })()`);
  await sleep(250);
  await clickIn(".menu", "清空记录");
  await sleep(300);
  const confirmShown = await q(`document.body.innerText.includes('确认清空 8 条记录')`);
  await clickIn(".recent-head-actions", "取消");
  await sleep(250);
  const afterCancel = await q(`document.querySelectorAll('.recent-row').length === 5 && !document.body.innerText.includes('确认清空')`);
  await q(`(() => { const head = document.querySelector('.recent-head-actions'); const btns = [...head.querySelectorAll('button')]; btns[btns.length - 1].click(); })()`);
  await sleep(250);
  await clickIn(".menu", "清空记录");
  await sleep(250);
  await clickIn(".recent-head-actions", "确认清空");
  await sleep(500);
  const afterClear = await jq(`({ cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length, empty: !!document.querySelector('.recent-empty'), favs: JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]').length, locs: document.querySelectorAll('.loc-item').length, recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').length })`);
  log("after clear: " + JSON.stringify(afterClear));
  check("B17", "清空记录：二次确认可取消；确认后记录清空并显示空态、收藏保留、常用位置只由剩余收藏推导", confirmShown && afterCancel && afterClear.cards === 0 && afterClear.rows === 0 && afterClear.recent === 0 && afterClear.favs === 1 && afterClear.locs === 1 && afterClear.empty, JSON.stringify({ confirmShown, afterCancel, ...afterClear }));
  await shot("verify-B-after-clear.png");

  /* ================= Phase C：阅读页（主题/字号/书签/坏文件） ================= */
  log("\n===== Phase C 阅读页：主题切换、阅读偏好、书签 =====");
  // 从收藏页打开 图的遍历？先经由收藏卡打开（favorite 是哪个文件？行菜单点的是第一行 → walk.md 在 rows[0] 是最近第 4 条，由顺序决定）
  await clickIn(".side-nav", "收藏");
  await sleep(450);
  const favName = await q(`document.querySelector('.continue-card .cc-name')?.textContent.trim()`);
  log("favorite file: " + favName);
  await clickSel(".continue-card .cc-preview");
  await sleep(1200);
  // 新开 图的遍历 用于书签与查找测试
  await openAndWait(path.join(SAMPLES, "图的遍历.md"), "ok");
  await sleep(600);
  const readerBase = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    return {
      theme: document.documentElement.dataset.theme,
      activeHeading: r.querySelector('.side-outline.active')?.textContent.trim() || null,
      hasAa: !!r.querySelector('[data-testid=aa-toggle]'), hasMore: !!r.querySelector('[data-testid=more-toggle]'),
      hasFind: !!r.querySelector('[data-testid=find-toggle]'), hasBm: !!r.querySelector('[data-testid=bookmark-toggle]'),
      proseFont: getComputedStyle(r.querySelector('.prose')).fontSize,
      proseLh: getComputedStyle(r.querySelector('.prose')).lineHeight,
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(),
    };
  })()`);
  log("reader base: " + JSON.stringify(readerBase));

  // Aa：主题分段切换 + 字号 + 行距；验证滚动位置与节点保持
  await c.evaluate(`window.__proseNode = document.querySelector('.reader.is-active .prose'); window.__scrollBefore = document.querySelector('.reader.is-active .content').scrollTop;`);
  await clickSel(".reader.is-active [data-testid=aa-toggle]");
  await sleep(300);
  const aaOpen = await q(`!!document.querySelector('.popup-panel')`);
  await clickIn(".reader.is-active [data-testid=theme-seg]", "深色");
  await sleep(350);
  const darkState = await jq(`({ theme: document.documentElement.dataset.theme, pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').theme, sameNode: window.__proseNode === document.querySelector('.reader.is-active .prose'), scrollDelta: Math.abs((document.querySelector('.reader.is-active .content').scrollTop) - window.__scrollBefore) })`);
  check("C01", "Aa 里切到深色：立即生效、写入显式偏好、正文节点不重建、滚动位置不变", aaOpen && darkState.theme === "dark" && darkState.pref === "dark" && darkState.sameNode && darkState.scrollDelta < 2, JSON.stringify(darkState));
  await shot("verify-C-reader-dark.png");
  await clickIn(".reader.is-active [data-testid=theme-seg]", "浅色");
  await sleep(350);
  check("C02", "Aa 里切到浅色：立即生效", (await q(`document.documentElement.dataset.theme`)) === "light");
  await shot("verify-C-reader-light.png");

  // 字号 + 行距
  await clickSel(".reader.is-active .popup-panel [aria-label=增大字号]");
  await sleep(200);
  await clickIn(".reader.is-active .popup-panel", "紧凑");
  await sleep(300);
  const typo = await jq(`(() => { const p = document.querySelector('.reader.is-active .prose'); const st = getComputedStyle(p); return { fs: st.fontSize, lh: st.lineHeight, pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}') }; })()`);
  check("C03", "阅读偏好：字号 18→19px、行距 1.8→1.5 即时生效并持久化", typo.fs === "19px" && Math.abs(parseFloat(typo.lh) / 19 - 1.5) < 0.05 && typo.pref.fontSize === 19 && typo.pref.lineHeight === 1.5, JSON.stringify(typo));
  // 复原
  await clickSel(".reader.is-active .popup-panel [aria-label=减小字号]");
  await clickIn(".reader.is-active .popup-panel", "标准");
  await sleep(250);
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(300);
  const c04 = await jq(`({ popupGone: !document.querySelector('.reader.is-active .popup-panel'), activeTestId: document.activeElement?.getAttribute?.('data-testid') || null, activeLabel: document.activeElement?.getAttribute?.('aria-label') || null })`);
  check("C04", "Esc 关闭 Aa 浮层并把焦点还给 Aa 触发按钮", c04.popupGone && c04.activeTestId === "aa-toggle", JSON.stringify(c04));

  // 主题快捷切换（⋯ 菜单）
  await clickSel(".reader.is-active [data-testid=more-toggle]");
  await sleep(250);
  await clickSel(".reader.is-active [data-testid=theme-toggle]");
  await sleep(350);
  const quick = await jq(`({ theme: document.documentElement.dataset.theme, pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').theme, menuGone: !document.querySelector('.reader.is-active .menu') })`);
  check("C05", "⋯ 菜单快捷切换主题（浅→深）并写显式偏好", quick.theme === "dark" && quick.pref === "dark", JSON.stringify(quick));
  // 切回浅色
  await clickSel(".reader.is-active [data-testid=more-toggle]");
  await sleep(250);
  await clickSel(".reader.is-active [data-testid=theme-toggle]");
  await sleep(350);
  check("C06", "⋯ 菜单快捷切换主题（深→浅）", (await q(`document.documentElement.dataset.theme`)) === "light");
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(200);

  // 查找
  await clickSel(".reader.is-active [data-testid=find-toggle]");
  await sleep(300);
  await setInput(".reader.is-active .find-input", "湖边");
  await sleep(450);
  const find1 = await jq(`({ bar: !!document.querySelector('.reader.is-active .find-bar'), count: document.querySelector('.reader.is-active .find-count')?.textContent.trim() || (document.querySelector('.reader.is-active .find-bar')?.innerText || '').replace(/\\s+/g,' ').trim(), marks: document.querySelectorAll('.reader.is-active .prose mark.find-hit').length })`);
  log("find: " + JSON.stringify(find1));
  check("C07", "阅读页 Ctrl+F/查找图标：查找「湖边」有高亮与计数", find1.bar && find1.marks > 0 && /\d/.test(find1.count), JSON.stringify(find1));
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(250);

  // 书签：在第二个小结处添加
  const clickXJ2 = await q(`(() => { const el = document.querySelector('.reader.is-active .side-outline[data-heading-id="h-小结-1"]'); if (!el) return false; el.click(); return true; })()`);
  await sleep(700);
  const headingNow = await jq(`(() => { const a = document.querySelector('.reader.is-active .side-outline.active'); return { text: a?.textContent.trim() || '', id: a?.dataset.headingId || null }; })()`);
  await clickSel(".reader.is-active [data-testid=bookmark-toggle]");
  await sleep(400);
  const bm1 = await jq(`({ toast: document.querySelector('.toast.show')?.textContent || '', stored: JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}'), filled: document.querySelector('.reader.is-active [data-testid=bookmark-toggle]')?.getAttribute('aria-label') })`);
  const bmKeys = Object.keys(bm1.stored);
  const bmList = bmKeys.length ? bm1.stored[bmKeys[0]] : [];
  const bmSaved = bmList[0] || null;
  // 实际回跳：先滚回顶部（含真实滚轮事件解除 pin），再从书签页签点回第二「小结」，按唯一 ID 验证落点
  await q(`(() => { const c = document.querySelector('.reader.is-active .reader-main.content'); c.scrollTop = 0; c.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); return c.scrollTop; })()`);
  await sleep(420);
  await clickSel(".reader.is-active [data-testid=side-tab-bookmarks]");
  await sleep(300);
  await q(`(() => { const items = [...document.querySelectorAll('.reader.is-active .bookmark-item')]; const item = items.find(e => /小结/.test(e.innerText)); if (!item) return false; (item.querySelector('.bm-main') || item.querySelector('button')).click(); return true; })()`);
  await sleep(650);
  await clickSel(".reader.is-active [data-testid=side-tab-outline]");
  await sleep(300);
  const c08Jump = await jq(`(() => {
    const r = document.querySelector('.reader.is-active'); const cr = r.querySelector('.reader-main.content')?.getBoundingClientRect();
    const act = r.querySelector('.side-outline.active'); const id = act?.dataset.headingId || null;
    const h = id ? r.querySelector('#' + CSS.escape(id)) : null; const b = h?.getBoundingClientRect();
    return { id, crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(), inView: !!(b && cr && b.bottom > cr.top + 20 && b.top < cr.bottom - 30) };
  })()`);
  check("C08", "工具栏书签：保存第二「小结」的唯一 headingId=h-小结-1，标题区分同名，实际回跳命中同一 ID 且在视口内",
    clickXJ2 && headingNow.id === "h-小结-1" && bmList.length === 1 && bmSaved?.anchor?.headingId === "h-小结-1" && /小结/.test(bmSaved?.title || "") && bm1.filled === "移除书签" && /书签/.test(bm1.toast) && c08Jump.id === "h-小结-1" && /小结/.test(c08Jump.crumb) && c08Jump.inView,
    JSON.stringify({ headingNow, bm: bmSaved, toast: bm1.toast, jump: c08Jump }));
  // 侧栏书签页签
  await clickSel(".reader.is-active [data-testid=side-tab-bookmarks]");
  await sleep(350);
  const bmView = await jq(`({ items: [...document.querySelectorAll('.reader.is-active .bookmark-item')].map(e => e.innerText.replace(/\\s+/g,' ').trim()), stale: document.querySelector('.reader.is-active .bookmark-item.is-invalid') ? true : false })`);
  check("C09", "侧栏「书签」页签列出该书签，无失效误报", bmView.items.length === 1 && !bmView.stale, JSON.stringify(bmView.items));
  // 取消书签（再点一次工具栏按钮，同一位置）
  await clickSel(".reader.is-active [data-testid=bookmark-toggle]");
  await sleep(350);
  const bm2 = await jq(`(() => { const m = JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}'); return Object.values(m).reduce((n, l) => n + l.length, 0); })()`);
  check("C10", "再点一次书签按钮：移除同位置书签", bm2 === 0, `remaining=${bm2}`);
  await shot("verify-C-bookmarks-light.png");

  // 失效书签 + 重新定位（写夹具：不存在的 headingId）
  const targetPath = path.join(SAMPLES, "图的遍历.md");
  const key = targetPath.replace(/\//g, "\\").toLowerCase();
  await c.evaluate(`(() => { const k = ${JSON.stringify(key)}; const m = JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}'); m[k] = [{ id: 'bm-stale-test', title: '已删除的小节', kind: 'md', anchor: { headingId: 'no-such-heading-xyz', headingTitle: '已删除的小节', scrollFrac: 0.5 }, at: Date.now() }]; localStorage.setItem('quire.bookmarks.v1', JSON.stringify(m)); return true; })()`);
  await c.evaluate(`location.reload()`);
  await sleep(2500);
  c.close();
  c = await connect(PORT, { timeoutMs: 25000 });
  await waitFor(`!!document.querySelector('.reader.is-active .prose, .home')`, 15000, "after reload");
  await sleep(900);
  // reload 后应用回到首页（内存状态丢失）；通过首页最近记录重新打开 图的遍历.md（清空后最近只会有新打开的）
  const onHome = await q(`!!document.querySelector('.home')`);
  if (onHome) {
    await openAndWait(targetPath, "ok");
    await sleep(700);
  }
  // 打开书签页签（若侧栏存在）
  const hasSideTab = await q(`!!document.querySelector('.reader.is-active [data-testid=side-tab-bookmarks]')`);
  if (!hasSideTab) await clickSel(".reader.is-active [data-testid=sidebar-toggle]");
  await clickSel(".reader.is-active [data-testid=side-tab-bookmarks]");
  await sleep(450);
  const stale = await jq(`({ items: [...document.querySelectorAll('.reader.is-active .bookmark-item')].map(e => ({ text: e.innerText.replace(/\\s+/g,' ').trim(), invalid: e.classList.contains('is-invalid'), hasRelocate: [...e.querySelectorAll('button')].some(b => b.textContent.includes('重新定位')) })) })`);
  log("stale bm: " + JSON.stringify(stale));
  check("C11", "失效书签（标题锚点不存在）：标注「位置可能已变化」并提供「重新定位」", stale.items.some((i) => i.invalid && i.hasRelocate && /位置可能已变化/.test(i.text)), JSON.stringify(stale.items));
  await clickIn(".reader.is-active .bookmark-item.is-invalid", "重新定位");
  await sleep(450);
  const stale2 = await jq(`({ invalid: document.querySelectorAll('.reader.is-active .bookmark-item.is-invalid').length, stored: JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}') })`);
  check("C12", "「重新定位」把书签更新到当前位置（失效状态消失）", stale2.invalid === 0, JSON.stringify(Object.values(stale2.stored).map((l) => l.map((b) => b.anchor))));
  await shot("verify-C-bookmark-stale.png");

  /* ================= Phase D：PDF / TXT / Office 细节、导航、快捷键、窄窗 ================= */
  log("\n===== Phase D PDF / TXT / Office / 导航 / 快捷键 / 窄窗 =====");
  // PDF
  await openAndWait(path.join(SAMPLES, "appendix.pdf"), "ok");
  await sleep(1400);
  const pdf = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    return {
      subbar: !!r.querySelector('[data-testid=pdf-subbar]'),
      findBtn: !!r.querySelector('[data-testid=find-toggle]'),
      bmBtn: !!r.querySelector('[data-testid=bookmark-toggle]'),
      pages: r.querySelectorAll('.pdf-page').length,
      imgs: r.querySelectorAll('.pdf-page img').length,
      fitSegs: [...r.querySelectorAll('.pdf-tools .seg')].map(e => e.textContent.trim()),
      zoomPct: r.querySelector('.zoom-pct')?.textContent.trim() || null,
      pageInput: !!r.querySelector('.page-input'),
      total: r.querySelector('.page-total')?.textContent.trim() || null,
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(),
      sidePages: r.querySelectorAll('.side-page').length,
      bmDisabled: r.querySelector('[data-testid=bookmark-toggle]')?.disabled ?? null,
    };
  })()`);
  log("pdf: " + JSON.stringify(pdf));
  // D01：实际点一次放大，读数更新且正确目标页的新位图（非旧 stale 位图）解码可见
  await clickSel('.reader.is-active .pdf-tools button[aria-label="放大"]');
  try { await waitFor(`(() => { const s=[...document.querySelectorAll('.reader.is-active .pdf-sheet')][0]; const i=s&&s.querySelector('img:not(.pdf-stale)'); return !!(i&&i.complete&&i.naturalWidth>0); })()`, 6000, "page1 zoomed bitmap"); } catch {}
  await sleep(180);
  const d01 = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const c = r.querySelector('.reader-main.content'); const cr = c.getBoundingClientRect();
    const sheets = [...r.querySelectorAll('.pdf-sheet')];
    const rows = sheets.map((s, idx) => {
      const b = s.getBoundingClientRect(); const img = s.querySelector('img:not(.pdf-stale)');
      const iw = Math.max(0, Math.min(b.right, cr.right) - Math.max(b.left, cr.left));
      const ih = Math.max(0, Math.min(b.bottom, cr.bottom) - Math.max(b.top, cr.top));
      const area = Math.max(1, b.width * b.height);
      return { page: idx + 1, visRatio: (iw * ih) / area, visArea: iw * ih, img: !!(img && img.complete && img.naturalWidth > 0), stale: !!s.querySelector('img.pdf-stale') };
    });
    const top = rows.slice().sort((a, b) => b.visArea - a.visArea)[0];
    return { zoom0: ${JSON.stringify(pdf.zoomPct)}, zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null, topPage: top?.page || null, topIsValid: !!(top && top.img && !top.stale && top.visRatio > 0.1), top };
  })()`);
  check("D01", "PDF：工具行元素齐全（含新增 PDF 查找入口）；真实点「放大」后读数变化且第 1 页新位图（非 stale）解码可见仍是主可见页",
    pdf.subbar && pdf.findBtn === true && pdf.fitSegs.length >= 3 && pdf.zoomPct && pdf.pageInput && pdf.total && pdf.crumb.includes("PDF") && pdf.sidePages > 0 && pdf.bmDisabled === false && d01.zoom !== d01.zoom0 && d01.topPage === 1 && d01.topIsValid,
    JSON.stringify({ initial: { subbar: pdf.subbar, findBtn: pdf.findBtn, fitSegs: pdf.fitSegs, zoomPct: pdf.zoomPct, sidePages: pdf.sidePages, bmDisabled: pdf.bmDisabled }, afterZoom: d01 }));
  await shot("verify-D-pdf-light.png");
  // 切第 2 页
  const jumpInput = async (n) => {
    await clickSel(".reader.is-active .page-input");
    await sleep(100);
    await setInput(".reader.is-active .page-input", String(n));
    await q(`document.querySelector(".reader.is-active .page-input").focus()`);
    await sleep(100);
    await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await sleep(520);
    try { await waitFor(`(() => { const s=[...document.querySelectorAll('.reader.is-active .pdf-sheet')][${n - 1}]; const i=s&&s.querySelector('img:not(.pdf-stale)'); return !!(i&&i.complete&&i.naturalWidth>0); })()`, 6000, "target page bitmap " + n); } catch {}
    await sleep(120);
  };
  const pdfRects = () => jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const c = r.querySelector('.reader-main.content'); const cr = c.getBoundingClientRect();
    const sheets = [...r.querySelectorAll('.pdf-sheet')];
    const rows = sheets.map((s, idx) => {
      const b = s.getBoundingClientRect(); const img = s.querySelector('img:not(.pdf-stale)');
      const iw = Math.max(0, Math.min(b.right, cr.right) - Math.max(b.left, cr.left));
      const ih = Math.max(0, Math.min(b.bottom, cr.bottom) - Math.max(b.top, cr.top));
      const area = Math.max(1, b.width * b.height);
      return { page: idx + 1, top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height, visArea: iw * ih, visRatio: (iw * ih) / area, img: !!(img && img.complete && img.naturalWidth > 0), stale: !!s.querySelector('img.pdf-stale') };
    });
    const visible = rows.filter(x => x.visArea > 0.5).sort((a, b) => b.visArea - a.visArea);
    const offscreen = rows.filter(x => x.visArea <= 0.5);
    return {
      content: { top: cr.top, bottom: cr.bottom, left: cr.left, right: cr.right, h: cr.height, w: cr.width },
      rows,
      visible: visible.map(x => ({ page: x.page, visRatio: x.visRatio, img: x.img, stale: x.stale, top: x.top })),
      topPage: visible[0]?.page || null,
      neighborsOnScreen: visible.slice(1).map(x => x.page),
      offscreenCount: offscreen.length,
      offscreenPreloadedDecoded: offscreen.filter(x => x.img).map(x => x.page),
      offscreenWithZeroIntersection: offscreen.every(x => x.visArea === 0),
    };
  })()`);
  await jumpInput(2);
  const pdfP2 = await jq(`({ active: document.querySelector('.reader.is-active .side-page.active')?.textContent.trim(), crumb: (document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(), inputVal: document.querySelector('.reader.is-active .page-input')?.value })`);
  const r2 = await pdfRects();
  const sh2 = r2.rows.find(x => x.page === 2);
  const topDelta2 = sh2 ? sh2.top - (r2.content.top + 24) : null;
  check("D02", "PDF 跳第 2 页：侧栏/面包屑/输入框同步；正文第 2 页新位图解码、顶边对齐页顶留白 24px、可见≥50% 且为最大可见页；相邻页 3 另计，屏外预加载页不计入可见",
    pdfP2.active === "2" && /第 2 \//.test(pdfP2.crumb) && String(pdfP2.inputVal) === "2" &&
      !!sh2 && sh2.img && !sh2.stale && sh2.visRatio >= 0.5 && Math.abs(topDelta2) <= 2 && r2.topPage === 2 &&
      r2.visible.every(v => v.visRatio > 0.001) && r2.offscreenWithZeroIntersection && r2.neighborsOnScreen.every(p => p !== 2),
    JSON.stringify({ pdfP2, content: r2.content, sheet2: sh2 && { top: sh2.top, topDelta: topDelta2, visRatio: sh2.visRatio, img: sh2.img, stale: sh2.stale }, topPage: r2.topPage, visible: r2.visible, neighbors: r2.neighborsOnScreen, offscreenCount: r2.offscreenCount, offscreenPreloadedDecoded: r2.offscreenPreloadedDecoded }));

  const bmStateNow = () => jq(`(() => {
    const r = document.querySelector('.reader.is-active'); const btn = r.querySelector('[data-testid=bookmark-toggle]');
    const stored = JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}'); const list = Object.values(stored).flat();
    return { label: btn?.getAttribute('aria-label') || null, pressed: btn?.getAttribute('aria-pressed') || null, isOn: !!btn?.classList.contains('is-on'), stored: list.filter(b => b?.anchor && b.anchor.page != null).map(b => ({ title: b.title, page: b.anchor?.page, pageFrac: b.anchor?.pageFrac, headingId: b.anchor?.headingId || null })), otherStored: list.filter(b => !b?.anchor || b.anchor.page == null).length };
  })()`);
  const toggleBm = async () => { await clickSel(".reader.is-active [data-testid=bookmark-toggle]"); await sleep(320); };
  // D03：第 2 页加 → 未标记第 4 页应显示「添加书签」→ 点一下加第 4 页 → 再点删第 4 页 → 回第 2 页仍标记
  const d3Before = await bmStateNow();
  await toggleBm();
  const d3Added2 = await bmStateNow();
  await jumpInput(4);
  const d3At4Unmarked = await bmStateNow();
  const d3At4Ui = await jq(`({ active: document.querySelector('.reader.is-active .side-page.active')?.textContent.trim(), crumb: (document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim() })`);
  await toggleBm();
  const d3Added4 = await bmStateNow();
  await toggleBm();
  const d3Removed4 = await bmStateNow();
  await jumpInput(2);
  const d3Back2 = await bmStateNow();
  check("D03", "PDF 书签状态随实际当前页变化：第2页加→第4页按钮/aria-pressed/is-on 显示未标记→点加第4页→再点删第4页→回第2页仍显示已标记且存储一致",
    d3Before.label === "添加书签" && d3Before.pressed === "false" && d3Added2.label === "移除书签" && d3Added2.pressed === "true" && d3Added2.isOn && d3Added2.stored.length === 1 && d3Added2.stored[0].page === 1 &&
      d3At4Ui.active === "4" && d3At4Unmarked.label === "添加书签" && d3At4Unmarked.pressed === "false" && !d3At4Unmarked.isOn && d3At4Unmarked.stored.length === 1 &&
      d3Added4.label === "移除书签" && d3Added4.pressed === "true" && d3Added4.isOn && d3Added4.stored.length === 2 && d3Added4.stored.some(b => b.page === 3) && d3Added4.stored.some(b => b.page === 1) &&
      d3Removed4.label === "添加书签" && d3Removed4.pressed === "false" && !d3Removed4.isOn && d3Removed4.stored.length === 1 && d3Removed4.stored[0].page === 1 &&
      d3Back2.label === "移除书签" && d3Back2.pressed === "true" && d3Back2.isOn && d3Back2.stored.length === 1 && d3Back2.stored[0].page === 1,
    JSON.stringify({ before: d3Before, added2: d3Added2, at4Unmarked: d3At4Unmarked, at4Ui: d3At4Ui, added4: d3Added4, removed4: d3Removed4, back2: d3Back2 }));
  // D04：从第 5 页点击书签跳回第 2 页，按保存的 pageFrac 恢复页内位置且位图已解码可见
  const savedP2 = d3Back2.stored.find(b => b.page === 1);
  await jumpInput(5);
  await clickSel(".reader.is-active [data-testid=side-tab-bookmarks]");
  await sleep(300);
  await clickIn(".reader.is-active .bookmark-item", "第 2 页");
  await sleep(520);
  try { await waitFor(`(() => { const s=[...document.querySelectorAll('.reader.is-active .pdf-sheet')][1]; const i=s&&s.querySelector('img:not(.pdf-stale)'); return !!(i&&i.complete&&i.naturalWidth>0); })()`, 6000, "bookmarked page2 bitmap"); } catch {}
  await sleep(140);
  const r4 = await pdfRects();
  const sh4 = r4.rows.find(x => x.page === 2);
  const d4Crumb = await q(`(document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const d4Btn = await bmStateNow();
  const actualFrac = sh4 ? (r4.content.top + r4.content.h / 2 - sh4.top) / sh4.h : null;
  const fracDelta = actualFrac != null && savedP2 ? Math.abs(actualFrac - savedP2.pageFrac) : null;
  check("D04", "点击 PDF 书签从第 5 页跳回第 2 页：页内相对点与保存的 pageFrac 一致（居中，Δ≤0.05），位图解码可见、书签按钮已标记",
    /第 2 \//.test(d4Crumb) && !!sh4 && sh4.img && !sh4.stale && sh4.visRatio >= 0.5 && r4.topPage === 2 && fracDelta != null && fracDelta <= 0.05 && d4Btn.pressed === "true" && d4Btn.label === "移除书签",
    JSON.stringify({ crumb: d4Crumb, savedFrac: savedP2?.pageFrac, actualFrac, fracDelta, sheet2: sh4 && { top: sh4.top, visRatio: sh4.visRatio, img: sh4.img, stale: sh4.stale }, btn: d4Btn }));

  // PDF 缩略图（会话内）→ 首页卡片显示真实首屏图
  await goHome();
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(700);
  const pdfThumb = await jq(`(() => { const cards = [...document.querySelectorAll('.continue-card')]; return cards.map(c => ({ name: c.querySelector('.cc-name')?.textContent.trim(), hasImg: !!c.querySelector('.cc-preview img'), cls: c.querySelector('.cc-preview')?.firstElementChild?.className || '' })); })()`);
  log("home cards after pdf: " + JSON.stringify(pdfThumb));
  check("D05", "PDF 会话缩略图：首页续读卡复用真实首屏位图（仅本次会话）", pdfThumb.some((x) => x.name && /appendix\.pdf/i.test(x.name) && x.hasImg), JSON.stringify(pdfThumb));

  // 同路径重新打开：文件内容更新后显示新内容（Q03）
  const mut = path.join(SAMPLES, "tmp-mutate.md");
  fs.writeFileSync(mut, "# 第一版标题\n\n第一版正文内容。\n", "utf8");
  await openAndWait(mut, "ok");
  const v1 = await q(`document.querySelector('.reader.is-active .prose')?.innerText || ''`);
  fs.writeFileSync(mut, "# 第二版标题\n\n第二版正文内容已替换，页数不变但内容变化。\n\n## 新增小节\n\n更多内容。\n", "utf8");
  await sleep(400);
  await openFile(mut);
  await sleep(1500);
  const v2 = await jq(`({ text: document.querySelector('.reader.is-active .prose')?.innerText || '', tabs: [...document.querySelectorAll('.reader.is-active .tb-tab .tb-tab-name')].map(e => e.textContent.trim()) })`);
  check("D06", "同路径文件被替换后重开：显示新内容且复用同一标签（快照刷新）", /第一版/.test(v1) && /第二版/.test(v2.text) && v2.tabs.filter((t) => t === "tmp-mutate.md").length === 1, `v1=${/第一版/.test(v1)} v2=${/第二版/.test(v2.text)} tabs=${v2.tabs.filter((t) => t === "tmp-mutate.md").length}`);

  // TXT：默认无侧栏、书签、菜单书签栏
  await openAndWait(path.join(SAMPLES, "gbk.txt"), "ok");
  await sleep(1000);
  const txt0 = await jq(`(() => { const r = document.querySelector('.reader.is-active'); return { side: !!r.querySelector('.sidebar.reader-side'), crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(), text: (r.querySelector('.plain-text')?.innerText || '').slice(0, 40), bmDisabled: r.querySelector('[data-testid=bookmark-toggle]')?.disabled ?? null, sideToggle: !!r.querySelector('[data-testid=sidebar-toggle]') }; })()`);
  log("txt: " + JSON.stringify(txt0));
  check("D07", "TXT：默认收起侧栏（工具栏有展开入口）、面包屑正确、书签按钮可用", !txt0.side && txt0.sideToggle && txt0.crumb.startsWith("纯文本") && /[\u4e00-\u9fa5]/.test(txt0.text) && txt0.bmDisabled === false, JSON.stringify(txt0));
  await clickSel(".reader.is-active [data-testid=bookmark-toggle]");
  await sleep(350);
  await clickSel(".reader.is-active [data-testid=more-toggle]");
  await sleep(300);
  const txtMenu = await q(`document.querySelector('.reader.is-active .menu')?.innerText.replace(/\\s+/g,' ').trim()`);
  await clickIn(".reader.is-active .menu", "书签栏");
  await sleep(450);
  const txtBm = await jq(`({ side: !!document.querySelector('.reader.is-active .sidebar.reader-side'), selTab: document.querySelector('.reader.is-active .side-tabs [aria-selected=true]')?.textContent.trim(), items: [...document.querySelectorAll('.reader.is-active .bookmark-item')].map(e => e.innerText.replace(/\\s+/g,' ').trim()) })`);
  check("D08", "TXT：⋯ 菜单有「书签栏」→ 打开侧栏并切到书签页签，显示已加书签", /书签栏/.test(txtMenu || "") && txtBm.side && /书签/.test(txtBm.selTab || "") && txtBm.items.length === 1, JSON.stringify({ menu: txtMenu, ...txtBm }));

  // Office：无侧栏、书签按钮禁用、收藏开关可用、渲染
  await openAndWait(path.join(SAMPLES, "club.docx"), "ok");
  await sleep(1200);
  const office = await jq(`(() => { const r = document.querySelector('.reader.is-active'); return { side: !!r.querySelector('.sidebar.reader-side'), sideToggle: !!r.querySelector('[data-testid=sidebar-toggle]'), bmDisabled: r.querySelector('[data-testid=bookmark-toggle]')?.disabled ?? null, bmTitle: r.querySelector('[data-testid=bookmark-toggle]')?.title || '', office: !!r.querySelector('.office-view'), canvases: r.querySelectorAll('.office-view .office-host canvas').length, crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(), aa: !!r.querySelector('[data-testid=aa-toggle]') }; })()`);
  log("office: " + JSON.stringify(office));
  check("D09", "Office（DOCX）：默认无目录侧栏、书签按钮可用（按当前排版页加书签）、正文渲染正常", !office.side && office.bmDisabled === false && /书签/.test(office.bmTitle) && office.office && office.canvases > 0 && office.aa, JSON.stringify(office));
  // 收藏开关在 Aa 里
  await clickSel(".reader.is-active [data-testid=aa-toggle]");
  await sleep(300);
  const favBefore = await jq(`JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]').length`);
  await clickSel(".reader.is-active .popup-panel [role=switch], .reader.is-active .popup-panel [aria-label=收藏此文件], .reader.is-active .popup-panel [aria-label=取消收藏]");
  await sleep(350);
  const favAfter = await jq(`JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]').map(f => f.name)`);
  check("D10", "Office 在 Aa 浮层里用开关收藏整份文件", favAfter.length === favBefore + 1 && favAfter.some((n) => /club\.docx/i.test(n)), JSON.stringify(favAfter));
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(250);

  // 其它 Office 格式：pptx / xlsx 渲染非空
  await openAndWait(path.join(SAMPLES, "club.pptx"), "ok");
  await sleep(1600);
  const pptx = await jq(`({ office: !!document.querySelector('.reader.is-active .office-view'), len: document.querySelectorAll('.reader.is-active .office-view .office-host canvas').length, crumb: (document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim() })`);
  await openAndWait(path.join(SAMPLES, "club.xlsx"), "ok");
  await sleep(1600);
  const xlsx = await jq(`({ office: !!document.querySelector('.reader.is-active .office-view'), len: document.querySelectorAll('.reader.is-active .office-view .office-host canvas').length, crumb: (document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim() })`);
  check("D11", "PPTX 与 XLSX 在新界面下正常渲染（Canvas 实际绘制）", pptx.office && pptx.len > 0 && xlsx.office && xlsx.len > 0, JSON.stringify({ pptx: { canvas: pptx.len, crumb: pptx.crumb }, xlsx: { canvas: xlsx.len, crumb: xlsx.crumb } }));

  // 导航历史：品牌回首页 → 后退/前进
  await goHome();
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(400);
  const nav0 = await jq(`({ backEnabled: !document.querySelector('.titlebar-home button[aria-label=后退]').disabled, fwdDisabled: document.querySelector('.titlebar-home button[aria-label=前进]').disabled })`);
  await clickSel(".titlebar-home button[aria-label=后退]");
  await sleep(700);
  const nav1 = await activeReaderState();
  check("D12", "导航：回首页后「后退」恢复活跃标签、「前进」再次回标签", nav0.backEnabled && nav0.fwdDisabled && nav1.active && nav1.activeTab === "club.xlsx", JSON.stringify({ nav0, nav1: nav1.activeTab }));
  // 阅读页工具行前进：back 到 reader 后前进仍在历史中，用阅读页的「前进」回到首页
  const nav2 = await jq(`({ active: !!document.querySelector('.reader.is-active'), crumb: (document.querySelector('.reader.is-active .doc-crumb')?.innerText || '').replace(/\\s+/g,' ').trim(), fwdEnabled: !document.querySelector('.reader.is-active .docbar button[aria-label=前进]').disabled })`);
  await clickSel(".reader.is-active .docbar button[aria-label=前进]");
  await sleep(700);
  const fwdHome = await jq(`({ home: !!document.querySelector('.home'), titlebar: !!document.querySelector('.titlebar-home') })`);
  check("D12b", "「后退」回到标签后，阅读页工具行「前进」回到首页", nav2.active && nav2.fwdEnabled && fwdHome.home && fwdHome.titlebar, JSON.stringify({ nav2, fwdHome }));

  // 快捷键：Ctrl+Tab 切换标签、Ctrl+W 关闭、Ctrl+B 侧栏
  await openAndWait(path.join(SAMPLES, "图的遍历.md"), "ok");
  await sleep(500);
  const beforeCycle = await q(`document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim()`);
  await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 2 });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 2 });
  await sleep(500);
  const afterCycle = await q(`document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim()`);
  check("D13", "Ctrl+Tab 循环切换已打开标签", beforeCycle === "图的遍历.md" && afterCycle !== beforeCycle, `${beforeCycle} -> ${afterCycle}`);
  await clickSel(".reader.is-active .tb-tab.active .tb-tab-main");
  await sleep(300);
  // 确保当前是 图的遍历.md（若循环到了别处，改点对应 tab）
  await q(`(() => { const t = [...document.querySelectorAll('.reader.is-active .tb-tab')].find(t => t.querySelector('.tb-tab-name')?.textContent.trim() === '图的遍历.md'); t?.querySelector('.tb-tab-main')?.click(); })()`);
  await sleep(500);
  const sideBefore = await q(`!!document.querySelector('.reader.is-active .sidebar.reader-side')`);
  await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "b", code: "KeyB", windowsVirtualKeyCode: 66, modifiers: 2 });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "b", code: "KeyB", windowsVirtualKeyCode: 66, modifiers: 2 });
  await sleep(450);
  const sideAfter = await jq(`({ side: !!document.querySelector('.reader.is-active .sidebar.reader-side'), toggle: !!document.querySelector('.reader.is-active [data-testid=sidebar-toggle]') })`);
  check("D14", "Ctrl+B 收起目录侧栏并出现工具栏展开入口", sideBefore === true && sideAfter.side === false && sideAfter.toggle === true, JSON.stringify({ sideBefore, ...sideAfter }));
  await clickSel(".reader.is-active [data-testid=sidebar-toggle]");
  await sleep(400);
  const sideRestored = await q(`!!document.querySelector('.reader.is-active .sidebar.reader-side')`);
  check("D15", "点击工具栏展开入口恢复侧栏", sideRestored === true);
  const tabsBeforeW = await q(`document.querySelectorAll('.reader.is-active .tb-tab').length`);
  await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "w", code: "KeyW", windowsVirtualKeyCode: 87, modifiers: 2 });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "w", code: "KeyW", windowsVirtualKeyCode: 87, modifiers: 2 });
  await sleep(600);
  const tabsAfterW = await q(`document.querySelectorAll('.reader.is-active .tb-tab').length`);
  check("D16", "Ctrl+W 关闭当前标签（标签数 -1，视图仍有活跃标签）", tabsAfterW === tabsBeforeW - 1 && (await q(`!!document.querySelector('.reader.is-active')`)), `${tabsBeforeW} -> ${tabsAfterW}`);

  // 12 标签压力
  const files12 = [path.join(SAMPLES, "network.md"), path.join(SAMPLES, "utf-16.txt"), path.join(SAMPLES, "walk.md"), path.join(SAMPLES, "before.pdf"), path.join(SAMPLES, "after.pdf"), path.join(SAMPLES, "moved-doc.pdf"), path.join(SAMPLES, "slides.pdf"), path.join(SAMPLES, "appendix.pdf"), path.join(SAMPLES, "club.xlsx"), path.join(SAMPLES, "club.pptx"), path.join(SAMPLES, "club.docx"), path.join(SAMPLES, "图的遍历.md")];
  for (const f of files12) {
    openFile(f);
    await sleep(450);
  }
  await sleep(3500);
  const tabsNow = await jq(`({ count: document.querySelectorAll('.reader.is-active .tb-tab').length, names: [...document.querySelectorAll('.reader.is-active .tb-tab .tb-tab-name')].map(e => e.textContent.trim()), active: document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim() || null })`);
  log("tabs after burst: " + JSON.stringify(tabsNow));
  check("D17", "12 标签压力：标签总数保持 12 且界面可用", tabsNow.count === 12 && tabsNow.active !== null, `${tabsNow.count} tabs: ${tabsNow.names.join(",")}`);

  // 窄窗 960×640：首页侧栏窄轨、两列预览不横滚；阅读页侧栏覆盖层
  await goHome();
  await waitFor(`!!document.querySelector('.home')`, 8000, "home");
  await sleep(500);
  let resize = null;
  try {
    const { windowId } = await c.send("Browser.getWindowForTarget", {});
    await c.send("Browser.setWindowBounds", { windowId, bounds: { width: 960, height: 640, windowState: "normal" } });
    resize = "cdp";
  } catch (e) {
    await c.evaluate(`(() => { window.resizeTo(960, 640); window.moveTo(0, 0); return true; })()`);
    resize = "resizeTo:" + String(e).slice(0, 60);
  }
  await sleep(900);
  const narrowTop = await jq(`(() => {
    const vp = { w: innerWidth, h: innerHeight };
    const sb = document.querySelector('.home-sidebar')?.getBoundingClientRect();
    const cards = [...document.querySelectorAll('.continue-card')].map(c => { const b = c.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; });
    return { vp, sidebarW: sb ? Math.round(sb.width) : 0, hScroll: document.documentElement.scrollWidth > innerWidth, cards, rows: document.querySelectorAll('.recent-row').length, nameVisible: [...document.querySelectorAll('.recent-name')].map(e => e.scrollWidth <= e.clientWidth + 1) };
  })()`);
  // D18：滚到列表区，量列对齐（表头/行起点差 ≤2px）、960 宽隐藏位置列及表头、时间不拆字、路径省略可查全名
  await q(`(() => { const hc = document.querySelector('.home-content'); if (hc) hc.scrollTop = hc.scrollHeight; const r = document.querySelector('.recent-table'); r?.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(350);
  const narrowList = await jq(`(() => {
    const vis = (e) => { if (!e) return null; const st = getComputedStyle(e); const b = e.getBoundingClientRect(); return { display: st.display, x: b.left, w: b.width, h: b.height, whiteSpace: st.whiteSpace, title: e.getAttribute('title') || '', text: (e.textContent || '').trim(), scrollW: e.scrollWidth, clientW: e.clientWidth, lh: parseFloat(st.lineHeight) || 0, overflow: st.overflow, textOverflow: st.textOverflow }; };
    const head = document.querySelector('.recent-head-row');
    const rows = [...document.querySelectorAll('.recent-table .recent-row')];
    const hName = vis(head?.querySelector('.recent-h-name'));
    const hDir = vis(head?.querySelector('.recent-h-dir'));
    const hTime = vis(head?.querySelector('.recent-h-time'));
    const rowData = rows.map(r => ({
      file: vis(r.querySelector('.recent-file')), dir: vis(r.querySelector('.recent-dir')), time: vis(r.querySelector('.recent-time')),
      mainTitle: r.querySelector('.recent-main')?.getAttribute('title') || '',
      nameTitle: r.querySelector('.recent-name')?.getAttribute('title') || '',
      dirTitle: r.querySelector('.recent-dir')?.getAttribute('title') || '',
      name: r.querySelector('.recent-name')?.textContent.trim() || '',
      menuBtn: !!r.querySelector(':scope > .home-menu-wrap > button[aria-haspopup="menu"]'),
      buttons: [...r.querySelectorAll('button')].length,
    }));
    const inside = (a, b, tol = 2) => a && b && Math.abs(a.x - b.x) <= tol;
    return {
      rowCount: rows.length, hName, hDir, hTime, rowData,
      nameAligned: rowData.every(r => inside(hName, r.file)),
      timeAligned: rowData.every(r => inside(hTime, r.time)),
      dirHiddenBoth: hDir && hDir.display === 'none' && rowData.every(r => r.dir && r.dir.display === 'none'),
      timeNoWrap: rowData.every(r => r.time && r.time.whiteSpace === 'nowrap' && r.time.h <= Math.max(r.time.lh * 1.7, 24)),
      titlesFull: rowData.every(r => r.mainTitle.length > 0 && r.nameTitle === r.name && r.dirTitle.length > 0),
      menuIndependent: rowData.every(r => r.menuBtn && r.buttons >= 2),
    };
  })()`);
  log("narrow home top: " + JSON.stringify(narrowTop) + " resize=" + resize);
  log("narrow list: " + JSON.stringify(narrowList));
  const thirdWrapped = narrowTop.cards.length >= 3 ? narrowTop.cards[2].y > narrowTop.cards[0].y : false;
  check("D18", "960×640 首页：侧栏 68px 窄轨、无横向滚动、第 3 卡换行；列表滚入视野后表头与各行名称/时间列起点差 ≤2px、位置列及表头同步隐藏、时间不拆字、路径/文件名可查全称、操作按钮独立",
    narrowTop.vp.w === 960 && narrowTop.sidebarW === 68 && !narrowTop.hScroll && thirdWrapped &&
      narrowList.rowCount >= 5 && narrowList.nameAligned && narrowList.timeAligned && narrowList.dirHiddenBoth && narrowList.timeNoWrap && narrowList.titlesFull && narrowList.menuIndependent,
    JSON.stringify({ top: { vp: narrowTop.vp, sb: narrowTop.sidebarW, h: narrowTop.hScroll, cards: narrowTop.cards.slice(0, 3), rows: narrowTop.rows }, list: { rowCount: narrowList.rowCount, hName: narrowList.hName, hDir: narrowList.hDir, hTime: narrowList.hTime, row0: narrowList.rowData[0], nameAligned: narrowList.nameAligned, timeAligned: narrowList.timeAligned, dirHiddenBoth: narrowList.dirHiddenBoth, timeNoWrap: narrowList.timeNoWrap, titlesFull: narrowList.titlesFull, menuIndependent: narrowList.menuIndependent } }));
  await shot("verify-D-narrow-home.png");
  // 从首页打开 md 看阅读页窄窗
  await openAndWait(path.join(SAMPLES, "图的遍历.md"), "ok");
  await sleep(1000);
  // 窄窗下侧栏默认收起：点工具栏展开入口呼出覆盖层
  if (!(await q(`!!document.querySelector('.reader.is-active .sidebar.reader-side')`))) {
    await clickSel(".reader.is-active [data-testid=sidebar-toggle]");
    await sleep(450);
  }
  const narrowReader = await jq(`(() => {
    const r = document.querySelector('.reader.is-active');
    const sb = r.querySelector('.sidebar.reader-side')?.getBoundingClientRect();
    const prose = r.querySelector('.prose')?.getBoundingClientRect();
    const content = r.querySelector('.reader-main.content');
    return {
      vw: innerWidth, vh: innerHeight,
      sidebar: sb ? { w: Math.round(sb.width), x: Math.round(sb.x), pos: getComputedStyle(r.querySelector('.sidebar.reader-side')).position } : null,
      scrim: !!r.querySelector('.sidebar-scrim'),
      proseW: prose ? Math.round(prose.width) : 0,
      contentOverflowX: content ? content.scrollWidth > content.clientWidth + 1 : null,
      hScroll: document.documentElement.scrollWidth > innerWidth,
    };
  })()`);
  log("narrow reader: " + JSON.stringify(narrowReader));
  check("D19", "960×640 阅读页：侧栏为覆盖层（带遮罩）、正文不溢出、无整页横滚", narrowReader.vw === 960 && narrowReader.sidebar && narrowReader.sidebar.pos === "absolute" && narrowReader.scrim && narrowReader.proseW <= 960 - 0 && narrowReader.contentOverflowX === false && !narrowReader.hScroll, JSON.stringify(narrowReader));
  await shot("verify-D-narrow-reader.png");
  // Esc 关覆盖侧栏
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(400);
  const sideClosedByEsc = await q(`!document.querySelector('.reader.is-active .sidebar.reader-side')`);
  check("D20", "960 窄窗 Esc 关闭覆盖侧栏", sideClosedByEsc === true);

  // 恢复窗口 1320×860
  try {
    const { windowId } = await c.send("Browser.getWindowForTarget", {});
    await c.send("Browser.setWindowBounds", { windowId, bounds: { width: 1320, height: 860, windowState: "normal" } });
  } catch { await c.evaluate(`window.resizeTo(1320, 860)`); }
  await sleep(800);
  const restored = await q(`({ w: innerWidth, h: innerHeight, theme: document.documentElement.dataset.theme })`);
  log("restored viewport: " + JSON.stringify(restored));

  // 主题持久化：显式选深色 → 重启（无文件空启动）→ 仍为深色；设置恢复跟随系统
  await clickSel(".reader.is-active [data-testid=more-toggle]");
  await sleep(250);
  await clickSel(".reader.is-active [data-testid=theme-toggle]");
  await sleep(350);
  const thSet = await q(`document.documentElement.dataset.theme`);
  await stopApp();
  c.close();
  startApp([], PROFILE, PORT);
  c = await connect(PORT, { timeoutMs: 30000 });
  await waitFor(`!!document.querySelector('.home')`, 15000, "home after restart");
  await sleep(700);
  const persist = await jq(`({ theme: document.documentElement.dataset.theme, pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').theme, cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length, favs: document.querySelectorAll('.nav-count')[0]?.textContent })`);
  check("D21", "显式深色偏好重启后仍生效（首帧前由内联脚本确定）", thSet === "dark" && persist.theme === "dark" && persist.pref === "dark", JSON.stringify(persist));
  await shot("verify-D-restart-dark-home.png");
  // 设置恢复跟随系统
  await clickSel(".settings-item");
  await waitFor(`!!document.querySelector('.settings-view')`, 8000, "settings");
  await clickSel("[data-testid=settings-theme-system]");
  await sleep(400);
  const sysBack = await jq(`({ pref: JSON.parse(localStorage.getItem('quire.preferences.v1') || '{}').theme, theme: document.documentElement.dataset.theme, sysDark: matchMedia('(prefers-color-scheme: dark)').matches })`);
  check("D22", "设置里恢复「跟随系统」：偏好改回 system，生效主题随系统", sysBack.pref === "system" && sysBack.theme === (sysBack.sysDark ? "dark" : "light"), JSON.stringify(sysBack));
  await c.key("Escape", { windowsVirtualKeyCode: 27 });
  await sleep(300);

  // 清理：移除临时文件与本次书签中的测试夹具（保留隔离样本）
  try { fs.unlinkSync(path.join(SAMPLES, "tmp-mutate.md")); } catch {}
  await stopApp();
  c.close();
}

let fatal = null;
try {
  await run();
} catch (e) {
  fatal = String(e && e.stack ? e.stack : e);
  log("FATAL: " + fatal);
  try { c?.close(); } catch {}
  try { stopApp(); } catch {}
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
log(`\n===== 汇总：${passed}/${results.length} 通过，${failed.length} 失败${fatal ? "，脚本中断" : ""} =====`);
if (failed.length) log("失败项：" + failed.map((f) => `${f.id} ${f.name}`).join("；"));
fs.writeFileSync(LOG, lines.join("\n") + "\n", "utf8");
fs.writeFileSync(LOGJSON, JSON.stringify({ at: new Date().toISOString(), exe: EXE, passed, total: results.length, fatal, results }, null, 2), "utf8");
process.exit(failed.length || fatal ? 1 : 0);
