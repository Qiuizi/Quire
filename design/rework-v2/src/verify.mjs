// Interaction + layout sanity checks for the three mockups (headless Edge, 1320×860).
// Writes shots/interaction-checks.json and optional review captures to .checks/.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect } from "../../../verification/next-stage/scripts/cdp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const profileTag = `quire-rework-verify-${process.pid}-${Date.now()}`;
const profile = path.join(os.tmpdir(), profileTag);
const checkDir = path.join(os.tmpdir(), "quire-rework-check-shots");
const port = 9467;
const webPort = 18992;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function killEdgeProfile() {
  if (process.platform === "win32") {
    spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileTag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: "ignore" }
    );
  }
}
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, urlPath === "/" ? "light-desktop.html" : urlPath);
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(webPort, "127.0.0.1", r));
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
fs.rmSync(checkDir, { recursive: true, force: true });
fs.mkdirSync(checkDir, { recursive: true });

const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--force-device-scale-factor=1", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1320,860", `http://127.0.0.1:${webPort}/light-desktop.html?shot=1`], { stdio: "ignore" });

const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS" : "FAIL"), name, detail === undefined ? "" : JSON.stringify(detail)); }

let c;
try {
  c = await connect(port);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1320, height: 860, deviceScaleFactor: 1, mobile: false });
  const ev = (expr) => c.evaluate(expr);
  const shot = async (name) => { await c.screenshot(path.join(checkDir, name)); };
  const nav = async (file) => { await c.send("Page.navigate", { url: `http://127.0.0.1:${webPort}/${file}` }); await sleep(650); await ev(`document.fonts.ready.then(()=>true)`); await sleep(180); };
  const settleScroll = async (maxMs = 4000) => { let last = -1, stable = 0; const start = Date.now(); while (Date.now() - start < maxMs) { const y = await ev(`document.getElementById("content").scrollTop`); if (Math.abs(y - last) < 0.5) stable++; else stable = 0; last = y; if (stable >= 8) return y; await sleep(100); } return last; };

  /* ── 方向一 ── */
  await nav("light-desktop.html?shot=1");
  const d1 = await ev(`(() => ({
    tabs:[...document.querySelectorAll(".tab .tab-name")].map(e=>e.textContent.trim()),
    activeTab:document.querySelector(".tab.active .tab-name")?.textContent.trim(),
    activeToc:document.querySelector(".toc a.active")?.dataset.target,
    h1Top:Math.round(document.getElementById("doc-title").getBoundingClientRect().top),
    h2Top:Math.round(document.getElementById("s01").getBoundingClientRect().top),
    rowCount:document.querySelectorAll(".data-table tbody tr").length,
    tableTop:Math.round(document.querySelector(".table-block").getBoundingClientRect().top),
    shotBar:getComputedStyle(document.querySelector(".review-bar")).display,
    overflowX:document.documentElement.scrollWidth-innerWidth,
    font:getComputedStyle(document.querySelector(".sec p")).fontFamily,
    chars:document.querySelector(".sec p").textContent.length,
    figSvg:!!document.querySelector(".figure svg"),
  }))()`);
  check("D1 标签顺序与当前标签", JSON.stringify(d1.tabs) === JSON.stringify(["数据结构 · 06 图的遍历.md", "期末复习提纲.pdf", "实验报告.docx"]) && d1.activeTab === "数据结构 · 06 图的遍历.md", d1.tabs);
  check("D1 首屏无评审栏且无横向溢出", d1.shotBar === "none" && d1.overflowX === 0, { shotBar: d1.shotBar, overflowX: d1.overflowX });
  check("D1 首屏锚点为文档顶部，含正文/示意图/表格开头", d1.h1Top > 100 && d1.h1Top < 170 && d1.h2Top > 280 && d1.h2Top < 330 && d1.tableTop > 730 && d1.tableTop < 770 && d1.rowCount === 5 && d1.figSvg, { h1Top: d1.h1Top, h2Top: d1.h2Top, tableTop: d1.tableTop, rowCount: d1.rowCount });
  check("D1 默认目录高亮当前第一节", d1.activeToc === "s01", d1.activeToc);

  // 目录：点击第二个“小结”（s02-sub-1）应定位到“沿着一条路走到底 / 小结”，而非第一个同名小结
  await ev(`document.querySelector('.toc a[data-target="s02-sub-1"]').click()`);
  await settleScroll();
  const d1jump = await ev(`(() => { const el=document.getElementById("s02-sub-1"); const r=el.getBoundingClientRect(); const c=document.getElementById("content"); return { scrollTop:Math.round(c.scrollTop), headingTop:Math.round(r.top), firstSubTop:Math.round(document.getElementById("s01-sub-2").getBoundingClientRect().top), active:document.querySelector(".toc a.active")?.dataset.target, text:document.querySelector(".toc a.active")?.textContent.trim(), sec2Text:document.querySelector("#s02 h2")?.textContent.trim() }; })()`);
  check("D1 目录点击第二个“小结”定位到第二节", d1jump.active === "s02-sub-1" && d1jump.text === "小结" && d1jump.sec2Text.includes("沿着一条路走到底") && d1jump.headingTop > 100 && d1jump.headingTop < 150 && d1jump.firstSubTop < 0, d1jump);
  await shot("d1-second-summary.png");

  // 回到文档顶部
  await ev(`document.querySelector('.toc a[data-target="doc-title"]').click()`);
  await settleScroll();
  const d1top = await ev(`({ scrollTop: Math.round(document.getElementById("content").scrollTop), active: document.querySelector(".toc a.active")?.dataset.target })`);
  check("D1 目录根节点回到文档顶部", d1top.scrollTop === 0 && d1top.active === "doc-title", d1top);
  await ev(`document.querySelector('.toc a[data-target="s01"]').click()`);
  await settleScroll();

  // 目录显隐
  await ev(`document.getElementById("toggleToc").click()`); await sleep(120);
  const d1hide = await ev(`({ collapsed: stage.classList.contains("toc-collapsed"), expanded: document.getElementById("toggleToc").getAttribute("aria-expanded"), sidebarDisplay: getComputedStyle(document.querySelector(".sidebar")).display, pageLeft: Math.round(document.querySelector(".page").getBoundingClientRect().left) })`);
  check("D1 目录可收起并更新 aria-expanded", d1hide.collapsed && d1hide.expanded === "false" && d1hide.sidebarDisplay === "none", d1hide);
  await ev(`document.getElementById("toggleToc").click()`); await sleep(120);
  const d1show = await ev(`({ collapsed: stage.classList.contains("toc-collapsed"), expanded: document.getElementById("toggleToc").getAttribute("aria-expanded"), sidebarDisplay: getComputedStyle(document.querySelector(".sidebar")).display })`);
  check("D1 目录可重新展开", !d1show.collapsed && d1show.expanded === "true" && d1show.sidebarDisplay === "flex", d1show);

  // 字号
  await ev(`document.getElementById("fontInc").click(); document.getElementById("fontInc").click();`); await sleep(80);
  const d1font = await ev(`({ p: getComputedStyle(document.querySelector(".sec p")).fontSize, ol: getComputedStyle(document.querySelector(".sec ol")).fontSize, readSize: getComputedStyle(stage).getPropertyValue("--read-size") })`);
  check("D1 字号 A+ 联动正文与思考题", d1font.p === "19px" && d1font.ol === "19px", d1font);
  await shot("d1-font-plus.png");
  await ev(`document.getElementById("fontDec").click(); document.getElementById("fontDec").click();`); await sleep(80);
  const d1fontBack = await ev(`getComputedStyle(document.querySelector(".sec p")).fontSize`);
  check("D1 字号可恢复 17px", d1fontBack === "17px", d1fontBack);

  // 字体/内容中文检查
  check("D1 正文使用本地 Noto Sans SC 且首段为原文", /Noto Sans SC/.test(d1.font) && d1.chars > 40, { font: d1.font, chars: d1.chars });

  /* ── 方向二 ── */
  await nav("longform.html?shot=1");
  const d2 = await ev(`(() => ({
    meter:[document.getElementById("meterNum").textContent, document.getElementById("meterName").textContent],
    bars:[...document.querySelectorAll("#meterBars i")].map(i=>i.classList.contains("on")),
    drawerInert:document.getElementById("tocDrawer").inert,
    popInert:document.getElementById("docPop").inert,
    drawerLeft:Math.round(document.getElementById("tocDrawer").getBoundingClientRect().left),
    pageLeft:Math.round(document.querySelector(".page").getBoundingClientRect().left),
    tableTop:Math.round(document.querySelector(".table-block").getBoundingClientRect().top),
    overflowX:document.documentElement.scrollWidth-innerWidth,
    font:getComputedStyle(document.querySelector(".sec p")).fontFamily,
    h1Centered:(() => { const h=document.querySelector("#doc-title").getBoundingClientRect(); const b=document.getElementById("content"); const r=b.getBoundingClientRect(); return Math.abs((h.left+h.right)/2 - (r.left + b.clientWidth/2)) < 2; })(),
  }))()`);
  check("D2 顶栏单一章节/进度簇", JSON.stringify(d2.meter) === JSON.stringify(["01", "沿着距离向外找"]) && JSON.stringify(d2.bars) === JSON.stringify([true, false, false]), d2.meter);
  check("D2 无永久侧栏/浮层（初始 inert）", d2.drawerInert && d2.popInert && d2.drawerLeft < 0, { drawerLeft: d2.drawerLeft, drawerInert: d2.drawerInert, popInert: d2.popInert });
  check("D2 正文整窗居中并使用本地 Noto Serif SC", d2.h1Centered && /Noto Serif SC/.test(d2.font), { h1Centered: d2.h1Centered, font: d2.font });
  check("D2 首屏无横向溢出，表格开头可见", d2.overflowX === 0 && d2.tableTop > 700 && d2.tableTop < 730, { overflowX: d2.overflowX, tableTop: d2.tableTop });

  // 目录抽屉
  await ev(`document.getElementById("tocToggle").click()`); await sleep(300);
  const d2drawer = await ev(`({ open: stage.classList.contains("toc-open"), expanded: document.getElementById("tocToggle").getAttribute("aria-expanded"), inert: document.getElementById("tocDrawer").inert, left: Math.round(document.getElementById("tocDrawer").getBoundingClientRect().left), focus: document.activeElement?.id, subCount:[...document.querySelectorAll(".drawer-toc .toc-sub")].map(e=>e.textContent.trim()) })`);
  check("D2 目录抽屉按需展开、可聚焦且区分两个“小结”", d2drawer.open && d2drawer.expanded === "true" && !d2drawer.inert && d2drawer.left === 0 && d2drawer.focus === "tocClose" && d2drawer.subCount.filter(x => x === "小结").length === 2, d2drawer);
  await shot("d2-toc-drawer.png");

  // 点击第二个“小结”
  await ev(`document.querySelector('.drawer-toc a[data-target="s02-sub-1"]').click()`); await settleScroll();
  const d2jump = await ev(`(() => { const el=document.getElementById("s02-sub-1"); const r=el.getBoundingClientRect(); return { open: stage.classList.contains("toc-open"), scrollTop:Math.round(document.getElementById("content").scrollTop), headingTop:Math.round(r.top), firstSubTop:Math.round(document.getElementById("s01-sub-2").getBoundingClientRect().top), meter:[document.getElementById("meterNum").textContent, document.getElementById("meterName").textContent], bars:[...document.querySelectorAll("#meterBars i")].map(i=>i.classList.contains("on")), active:document.querySelector(".drawer-toc a.active")?.dataset.target, inert:document.getElementById("tocDrawer").inert, focus:document.activeElement?.id }; })()`);
  check("D2 目录第二个“小结”跳转后关闭抽屉并更新章节/进度", !d2jump.open && d2jump.inert && d2jump.active === "s02-sub-1" && d2jump.meter[0] === "02" && d2jump.meter[1] === "沿着一条路走到底" && JSON.stringify(d2jump.bars) === JSON.stringify([true, true, false]) && d2jump.headingTop > 60 && d2jump.headingTop < 100 && d2jump.firstSubTop < 0, d2jump);
  check("D2 抽屉关闭后焦点回到目录按钮", d2jump.focus === "tocToggle", d2jump.focus);
  await shot("d2-after-jump.png");

  // 键盘 Esc / Ctrl+B / 文档切换浮层
  await ev(`document.getElementById("tocToggle").click()`); await sleep(260);
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`); await sleep(260);
  const d2esc = await ev(`({ open: stage.classList.contains("toc-open"), focus: document.activeElement?.id })`);
  check("D2 Esc 关闭目录并归还焦点", !d2esc.open && d2esc.focus === "tocToggle", d2esc);

  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"b",ctrlKey:true,bubbles:true,cancelable:true}))`); await sleep(260);
  const d2ctrlB = await ev(`({ open: stage.classList.contains("toc-open"), focus: document.activeElement?.id })`);
  check("D2 Ctrl+B 打开目录并聚焦关闭按钮", d2ctrlB.open && d2ctrlB.focus === "tocClose", d2ctrlB);
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`); await sleep(200);

  await ev(`document.getElementById("docToggle").click()`); await sleep(280);
  const d2pop = await ev(`({ open: stage.classList.contains("doc-open"), expanded: document.getElementById("docToggle").getAttribute("aria-expanded"), inert: document.getElementById("docPop").inert, options:[...document.querySelectorAll(".doc-option .doc-name")].map(e=>e.textContent.trim()), focus: document.activeElement?.className, right: Math.round(document.getElementById("docPop").getBoundingClientRect().right) })`);
  check("D2 文档切换浮层按需展开且列出三份文档", d2pop.open && d2pop.expanded === "true" && !d2pop.inert && d2pop.options.length === 3 && d2pop.focus.includes("doc-option") && d2pop.right <= 1320, d2pop);
  await shot("d2-doc-popover.png");
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`); await sleep(200);
  const d2popEsc = await ev(`({ open: stage.classList.contains("doc-open"), inert: document.getElementById("docPop").inert, focus: document.activeElement?.id })`);
  check("D2 Esc 关闭文档浮层并归还焦点", !d2popEsc.open && d2popEsc.inert && d2popEsc.focus === "docToggle", d2popEsc);

  // 点击第三节验证进度条全部点亮
  await ev(`document.getElementById("tocToggle").click()`); await sleep(260);
  await ev(`document.querySelector('.drawer-toc a[data-target="s03"]').click()`); await settleScroll();
  const d2s3 = await ev(`({ meter:[document.getElementById("meterNum").textContent, document.getElementById("meterName").textContent], bars:[...document.querySelectorAll("#meterBars i")].map(i=>i.classList.contains("on")), active:document.querySelector(".drawer-toc a.active")?.dataset.target })`);
  check("D2 跳转第三节后章节/进度同步", d2s3.meter[0] === "03" && d2s3.meter[1] === "换一个条件再想一遍" && d2s3.bars.every(Boolean) && d2s3.active === "s03", d2s3);

  /* ── 方向三 ── */
  await nav("multi-doc.html?shot=1");
  const d3 = await ev(`(() => ({
    docs:[...document.querySelectorAll(".doc-row .doc-name")].map(e=>e.textContent.trim()),
    activeDoc:document.querySelector(".doc-row.active .doc-name")?.textContent.trim(),
    treeItems:[...document.querySelectorAll(".tree-item")].map(e=>e.textContent.trim()),
    activeTree:document.querySelector(".tree-item.active")?.dataset.target,
    railWidth:Math.round(document.querySelector(".rail").getBoundingClientRect().width),
    topTabs:document.querySelectorAll(".tab").length,
    tableArea:Math.round(document.querySelector(".data-table").getBoundingClientRect().bottom - document.querySelector(".data-table").getBoundingClientRect().top),
    tableBottom:Math.round(document.querySelector(".data-table").getBoundingClientRect().bottom),
    pageLeft:Math.round(document.querySelector(".page").getBoundingClientRect().left),
    overflowX:document.documentElement.scrollWidth-innerWidth,
    font:getComputedStyle(document.querySelector(".sec p")).fontFamily,
  }))()`);
  check("D3 单侧栏列三份文档，仅展开当前文档章节树", JSON.stringify(d3.docs) === JSON.stringify(["数据结构 · 06 图的遍历.md", "期末复习提纲.pdf", "实验报告.docx"]) && d3.activeDoc === "数据结构 · 06 图的遍历.md" && d3.treeItems.length === 6, { docs: d3.docs, treeItems: d3.treeItems.length });
  check("D3 无顶部标签重复、无横向溢出，正文使用 Noto Sans SC", d3.topTabs === 0 && d3.overflowX === 0 && /Noto Sans SC/.test(d3.font), { topTabs: d3.topTabs, overflowX: d3.overflowX });
  check("D3 首屏完整露出图与 BFS 表开头", d3.tableBottom <= 860 && d3.tableArea > 200 && d3.pageLeft === 358, { tableBottom: d3.tableBottom, pageLeft: d3.pageLeft });

  // 目录第二个“小结”定位
  await ev(`document.querySelector('.tree a[data-target="s02-sub-1"]').click()`); await settleScroll();
  const d3jump = await ev(`(() => { const el=document.getElementById("s02-sub-1"); const r=el.getBoundingClientRect(); return { scrollTop:Math.round(document.getElementById("content").scrollTop), headingTop:Math.round(r.top), firstSubTop:Math.round(document.getElementById("s01-sub-2").getBoundingClientRect().top), active:document.querySelector(".tree-item.active")?.dataset.target, sec2Text:document.querySelector("#s02 h2")?.textContent.trim() }; })()`);
  check("D3 侧栏树点击第二个“小结”定位到第二节", d3jump.active === "s02-sub-1" && d3jump.sec2Text.includes("沿着一条路走到底") && d3jump.headingTop > 30 && d3jump.headingTop < 70 && d3jump.firstSubTop < 0, d3jump);
  await shot("d3-second-summary.png");

  // 收起 / 展开侧栏
  await ev(`document.getElementById("railToggle").click()`); await sleep(180);
  const d3collapse = await ev(`({ collapsed: stage.classList.contains("rail-collapsed"), width: Math.round(document.querySelector(".rail").getBoundingClientRect().width), treeDisplay: getComputedStyle(document.querySelector(".tree")).display, label: document.getElementById("railToggle").getAttribute("aria-label"), pageLeft: Math.round(document.querySelector(".page").getBoundingClientRect().left) })`);
  check("D3 侧栏可收起成 64px 图标轨并更新按钮含义", d3collapse.collapsed && d3collapse.width === 64 && d3collapse.treeDisplay === "none" && d3collapse.label === "展开侧栏", d3collapse);
  await ev(`document.getElementById("content").scrollTo({top:0})`); await sleep(300);
  await shot("d3-rail-collapsed.png");
  await ev(`document.getElementById("railToggle").click()`); await sleep(180);
  const d3expand = await ev(`({ collapsed: stage.classList.contains("rail-collapsed"), width: Math.round(document.querySelector(".rail").getBoundingClientRect().width), label: document.getElementById("railToggle").getAttribute("aria-label") })`);
  check("D3 侧栏可重新展开", !d3expand.collapsed && d3expand.width === 284 && d3expand.label === "收起侧栏", d3expand);

  const failed = results.filter((r) => !r.ok);
  fs.mkdirSync(path.join(root, "checks"), { recursive: true });
  fs.writeFileSync(path.join(root, "checks", "interaction-checks.json"), JSON.stringify({ ranAt: new Date().toISOString(), viewport: "1320x860", passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  console.log(`TOTAL ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
} finally {
  try { c?.close(); } catch {}
  try { killEdgeProfile(); } catch {}
  await sleep(700);
  try { server.close(); } catch {}
  for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(300); } }
}