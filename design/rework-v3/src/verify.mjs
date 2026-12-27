// Interaction + layout + contrast checks for the three v3 mockups (headless Edge, 1320×860).
// Writes checks/interaction-checks.json and review captures of interactive states to a temp dir.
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
const profileTag = `quire-v3-verify-${process.pid}-${Date.now()}`;
const profile = path.join(os.tmpdir(), profileTag);
const checkDir = path.join(os.tmpdir(), "quire-v3-check-shots");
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
  const file = path.join(root, urlPath === "/" ? "quiet.html" : urlPath);
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(webPort, "127.0.0.1", r));
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
fs.rmSync(checkDir, { recursive: true, force: true });
fs.mkdirSync(checkDir, { recursive: true });

const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--force-device-scale-factor=1", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1320,860", `http://127.0.0.1:${webPort}/quiet.html?shot=1`], { stdio: "ignore" });

const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS" : "FAIL"), name, detail === undefined ? "" : JSON.stringify(detail)); }

// In-page helpers shared by all checks.
const PAGE_HELPERS = `
  const __lum=(c)=>{const [r,g,b]=c.map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b};
  const __parse=(s)=>{const m=String(s).match(/rgba?\\(([^)]+)\\)/);if(!m)return null;const p=m[1].split(",").map(x=>parseFloat(x));return {rgb:p.slice(0,3),a:p.length>3?p[3]:1}};
  const __bg=(el)=>{let n=el;while(n&&n!==document.documentElement){const c=__parse(getComputedStyle(n).backgroundColor);if(c&&c.a>0.99)return c.rgb;n=n.parentElement;}return [255,255,255]};
  const __ratio=(a,b)=>{const l1=__lum(a),l2=__lum(b);const [hi,lo]=l1>l2?[l1,l2]:[l2,l1];return (hi+0.05)/(lo+0.05)};
  const __contrast=(sels)=>sels.flatMap(s=>[...document.querySelectorAll(s)].map(el=>{
    const fg=__parse(getComputedStyle(el).color).rgb;
    return {sel:s,text:(el.textContent||"").trim().slice(0,14),ratio:+__ratio(fg,__bg(el)).toFixed(2)};
  }));
  const __chromeText=()=>{
    const out=[];
    for(const el of document.querySelectorAll("#stage *")){
      if(el.closest(".content")||el.closest("[hidden]"))continue;
      if(el.children.length)continue;
      const t=(el.textContent||"").trim(); if(!t)continue;
      const r=el.getBoundingClientRect(); if(!r.width||!r.height)continue;
      out.push(t);
    }
    return out;
  };
  const __minFont=(sel)=>{const els=[...document.querySelectorAll(sel)];return els.length?Math.min(...els.map(e=>parseFloat(getComputedStyle(e).fontSize))):null;};
`;

let c;
try {
  c = await connect(port);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1320, height: 860, deviceScaleFactor: 1, mobile: false });
  const ev = (expr) => c.evaluate(`(()=>{${PAGE_HELPERS};return (${expr});})()`);
  const run = (code) => c.evaluate(`(()=>{${PAGE_HELPERS};${code};return null;})()`);
  const shot = async (name) => { await c.screenshot(path.join(checkDir, name)); };
  const nav = async (file) => { await c.send("Page.navigate", { url: `http://127.0.0.1:${webPort}/${file}?shot=1` }); await sleep(650); await ev(`document.fonts.ready.then(()=>true)`); await sleep(200); };
  const settle = async (sel, maxMs = 4000) => { let last = -1, stable = 0; const start = Date.now(); while (Date.now() - start < maxMs) { const y = await ev(`document.querySelector(${JSON.stringify(sel)}).scrollTop`); if (Math.abs(y - last) < 0.5) stable++; else stable = 0; last = y; if (stable >= 8) return y; await sleep(100); } return last; };

  const firstScreen = async (contentSel) => {
    return ev(`(() => {
      const content=document.querySelector(${JSON.stringify(contentSel)});
      const p=content.closest(".pane");
      const r=(el)=>el?{top:Math.round(el.getBoundingClientRect().top),bottom:Math.round(el.getBoundingClientRect().bottom),left:Math.round(el.getBoundingClientRect().left),width:Math.round(el.getBoundingClientRect().width)}:null;
      const pEl=content.querySelector(".sec p");
      const cs=pEl?getComputedStyle(pEl):null;
      return {
        h1:r(content.querySelector("h1")), h2:r(content.querySelector(".sec-title")),
        figure:r(content.querySelector(".figure")), tableHead:r(content.querySelector(".data-table thead")),
        firstRow:r(content.querySelector(".data-table tbody tr")), rows:content.querySelectorAll(".data-table tbody tr").length,
        paras:[...content.querySelectorAll(".sec p")].filter(e=>{const b=e.getBoundingClientRect();return b.top<860&&b.bottom>0;}).length,
        font:cs?cs.fontFamily:null, size:cs?cs.fontSize:null, lh:cs?parseFloat(cs.lineHeight):null,
        cpl:pEl?Math.round(pEl.getBoundingClientRect().width/parseFloat(cs.fontSize)):null,
        overflowX:content.scrollWidth-content.clientWidth,
        pane:r(p),
      };
    })()`);
  };

  /* ───────────── 方案 A · 静读 ───────────── */
  await nav("quiet.html");
  const a1 = await firstScreen("#content");
  check("A 首屏露出标题、章节、正文、示意图与表格开头", a1.h1.top > 80 && a1.h1.top < 180 && a1.h2.top > 230 && a1.h2.top < 340 && a1.figure.bottom <= 823 && a1.tableHead.top < 823 && a1.firstRow.bottom <= 823 && a1.rows === 5 && a1.paras >= 3, { h1: a1.h1.top, h2: a1.h2.top, figBottom: a1.figure.bottom, tableHead: a1.tableHead.top, firstRowBottom: a1.firstRow.bottom, paras: a1.paras });
  check("A 正文 17px / 行高≥1.8 / 每行 38–44 字 / 无横向溢出", /Noto Serif SC/.test(a1.font) && a1.size === "17px" && a1.lh >= 30.6 && a1.cpl >= 38 && a1.cpl <= 44 && a1.overflowX === 0, { font: a1.font, size: a1.size, lh: a1.lh, cpl: a1.cpl, overflowX: a1.overflowX });
  const a2 = await ev(`(() => {
    const chrome=__chromeText();
    return {
      docNameCount:chrome.filter(t=>t.includes("数据结构 · 06 图的遍历.md")).length,
      chrome,
      footSec:document.getElementById("footSec").textContent.trim(),
      footPos:document.getElementById("footPos").textContent.trim(),
      ticks:[...document.querySelectorAll("#pbar .tick")].map(t=>parseFloat(t.style.left)),
      fill:document.getElementById("pfill").style.width,
      topBtns:[...document.querySelectorAll(".q-top .ibtn")].length,
      winBtns:document.querySelectorAll(".q-top .win-btn").length,
      minFont:__minFont(".q-top *, .pane-foot *, .pbar *"),
      contrast:__contrast([".pane-foot .foot-sec",".pane-foot .foot-pos",".doc-meta",".sec-num",".data-table th",".q-top .doc-btn",".toc .toc-num"]),
      overflowX:document.documentElement.scrollWidth-innerWidth,
      reviewBar:getComputedStyle(document.querySelector(".review-bar")).display,
    };
  })()`);
  check("A 文档名在界面只出现一次，底部只有一处章节/进度", a2.docNameCount === 1 && a2.footSec === "01 沿着距离向外找" && a2.footPos === "1 / 3" && a2.ticks.length === 2 && a2.ticks.every((t) => t > 0 && t < 100) && a2.fill === "0%", { docNameCount: a2.docNameCount, footSec: a2.footSec, footPos: a2.footPos, ticks: a2.ticks });
  check("A 顶栏 5 个图标按钮 + 3 个窗口控制，界面文字不小于 12px", a2.topBtns === 5 && a2.winBtns === 3 && a2.minFont >= 12, { topBtns: a2.topBtns, winBtns: a2.winBtns, minFont: a2.minFont });
  check("A 次要文字对比度 ≥4.5:1", a2.contrast.every((s) => s.ratio >= 4.5), a2.contrast);
  check("A 截图态隐藏评审栏且无横向溢出", a2.reviewBar === "none" && a2.overflowX === 0, { reviewBar: a2.reviewBar, overflowX: a2.overflowX });

  await ev(`document.getElementById("tocBtn").click()`); await sleep(160);
  const aToc = await ev(`(() => { const p=document.getElementById("tocPop"); const r=p.getBoundingClientRect(); return { hidden:p.hidden, expanded:document.getElementById("tocBtn").getAttribute("aria-expanded"), right:Math.round(r.right), bottom:Math.round(r.bottom), left:Math.round(r.left), items:[...p.querySelectorAll(".toc a")].map(a=>a.textContent.trim()) }; })()`);
  check("A 目录浮层按需展开且完整落在窗口内", !aToc.hidden && aToc.expanded === "true" && aToc.right <= 1320 && aToc.bottom <= 860 && aToc.items.length === 7, aToc);
  await shot("a-toc-pop.png");
  await ev(`document.querySelector('#tocPop a[data-target="s02-sub-1"]').click()`);
  await settle("#content");
  const aJump = await ev(`(() => { const el=document.getElementById("s02-sub-1"); const c=document.getElementById("content"); const r=el.getBoundingClientRect(); return { hidden:document.getElementById("tocPop").hidden, scrollTop:Math.round(c.scrollTop), headingTop:Math.round(r.top), firstSubTop:Math.round(document.getElementById("s01-sub-2").getBoundingClientRect().top), active:document.querySelector("#tocPop .toc a.active")?.dataset.target, footSec:document.getElementById("footSec").textContent.trim(), footPos:document.getElementById("footPos").textContent.trim(), fill:document.getElementById("pfill").style.width }; })()`);
  check("A 目录点击第二个“小结”定位到第二节并同步底部信息", aJump.hidden && aJump.active === "s02-sub-1" && aJump.headingTop > 40 && aJump.headingTop < 90 && aJump.firstSubTop < 0 && aJump.footSec === "02 沿着一条路走到底" && aJump.footPos === "2 / 3" && parseFloat(aJump.fill) > 0, aJump);
  await shot("a-after-jump.png");

  await ev(`document.getElementById("bmBtn").click()`); await sleep(220);
  const aBm = await ev(`({ opacity:getComputedStyle(document.querySelector(".ribbon")).opacity, pressed:document.getElementById("bmBtn").getAttribute("aria-pressed") })`);
  await ev(`document.getElementById("bmBtn").click()`); await sleep(220);
  const aBm2 = await ev(`({ opacity:getComputedStyle(document.querySelector(".ribbon")).opacity, pressed:document.getElementById("bmBtn").getAttribute("aria-pressed") })`);
  check("A 书签丝带可切换并同步 aria-pressed", aBm.opacity === "1" && aBm.pressed === "true" && aBm2.opacity === "0" && aBm2.pressed === "false", { on: aBm, off: aBm2 });

  await ev(`document.getElementById("setBtn").click()`); await sleep(160);
  const aSet = await ev(`(() => { const p=document.getElementById("setPop"); const r=p.getBoundingClientRect(); return { hidden:p.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), swatches:p.querySelectorAll(".sw").length }; })()`);
  await run(`document.querySelector("#setPop .inc").click();document.querySelector("#setPop .inc").click();document.querySelector("#setPop .sw-sepia").click();`); await sleep(140);
  const aSet2 = await ev(`({ size:getComputedStyle(document.querySelector(".sec p")).fontSize, bg:getComputedStyle(document.getElementById("app")).backgroundColor, val:document.querySelector("#setPop .val").textContent })`);
  await shot("a-settings-sepia.png");
  await run(`document.querySelector("#setPop .dec").click();document.querySelector("#setPop .dec").click();document.querySelector("#setPop .sw-def").click();`); await sleep(140);
  const aSet3 = await ev(`({ size:getComputedStyle(document.querySelector(".sec p")).fontSize, bg:getComputedStyle(document.getElementById("app")).backgroundColor })`);
  check("A 阅读设置可调字号与主题并可恢复", !aSet.hidden && aSet.right <= 1320 && aSet.swatches === 4 && aSet2.size === "19px" && aSet2.bg === "rgb(246, 241, 231)" && aSet3.size === "17px" && aSet3.bg === "rgb(255, 255, 255)", { pop: aSet, changed: aSet2, restored: aSet3 });
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`); await sleep(140);
  const aEsc = await ev(`document.getElementById("setPop").hidden`);
  check("A Esc 关闭浮层", aEsc === true, { hidden: aEsc });

  await ev(`document.getElementById("docBtn").click()`); await sleep(160);
  const aMenu = await ev(`(() => { const m=document.getElementById("docMenu"); const r=m.getBoundingClientRect(); return { hidden:m.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), names:[...m.querySelectorAll(".mi-name")].map(e=>e.textContent.trim()) }; })()`);
  await shot("a-doc-menu.png");
  await ev(`document.querySelector("#docMenu .menu-item").click()`); await sleep(140);
  const aMenu2 = await ev(`document.getElementById("docMenu").hidden`);
  check("A 文档菜单列出三份已打开文档并可关闭", !aMenu.hidden && aMenu.right <= 1320 && aMenu.bottom <= 860 && JSON.stringify(aMenu.names) === JSON.stringify(["数据结构 · 06 图的遍历.md", "期末复习提纲.pdf", "实验报告.docx", "打开文件…"]) && aMenu2 === true, { menu: aMenu, closed: aMenu2 });

  /* ───────────── 方案 B · 侧栏 ───────────── */
  await nav("sidebar.html");
  const b1 = await firstScreen("#content");
  check("B 首屏露出标题、章节、正文、示意图与表格开头", b1.h1.top > 80 && b1.h1.top < 180 && b1.h2.top > 230 && b1.h2.top < 340 && b1.figure.bottom <= 823 && b1.tableHead.top < 823 && b1.firstRow.bottom <= 823 && b1.rows === 5 && b1.paras >= 3, { h1: b1.h1.top, h2: b1.h2.top, figBottom: b1.figure.bottom, tableHead: b1.tableHead.top, firstRowBottom: b1.firstRow.bottom });
  check("B 正文 17px / 行高≥1.8 / 每行 38–44 字 / 无横向溢出", /Noto Serif SC/.test(b1.font) && b1.size === "17px" && b1.lh >= 30.6 && b1.cpl >= 38 && b1.cpl <= 44 && b1.overflowX === 0, { size: b1.size, lh: b1.lh, cpl: b1.cpl, overflowX: b1.overflowX });
  const b2 = await ev(`(() => {
    const chrome=__chromeText();
    return {
      sideWidth:Math.round(document.querySelector(".side").getBoundingClientRect().width),
      bookTitle:document.querySelector(".book-title").textContent.trim(),
      bookSub:document.querySelector(".book-sub").textContent.trim(),
      tocItems:[...document.querySelectorAll(".side .toc a")].map(a=>a.textContent.trim()),
      active:document.querySelector(".side .toc a.active")?.dataset.target,
      tabs:[...document.querySelectorAll(".side-foot .ibtn")].map(b=>b.getAttribute("aria-label")),
      tabOn:[...document.querySelectorAll(".side-foot .ibtn.on")].map(b=>b.getAttribute("aria-label")),
      paneSec:document.getElementById("paneSec").textContent.trim(),
      footPos:document.getElementById("footPos").textContent.trim(),
      docNameCount:chrome.filter(t=>t.includes("数据结构 · 06 图的遍历.md")).length,
      minFont:__minFont(".side *, .pane-head *, .pane-foot *"),
      contrast:__contrast([".pane-head .pane-sec",".pane-foot .foot-pos",".side .book-sub",".side .toc .toc-num",".side .toc .toc-sub",".doc-meta",".sec-num",".data-table th"]),
      overflowX:document.documentElement.scrollWidth-innerWidth,
    };
  })()`);
  check("B 侧栏 300px，文档身份 + 7 条目录 + 三页签", b2.sideWidth === 300 && b2.bookTitle === "数据结构 · 06 图的遍历.md" && b2.tocItems.length === 7 && b2.tabs.length === 3 && JSON.stringify(b2.tabOn) === JSON.stringify(["目录"]) && b2.active === "doc-title", { sideWidth: b2.sideWidth, tocItems: b2.tocItems, tabs: b2.tabs, active: b2.active });
  check("B 页眉只显示当前章节，文档名只出现一次", b2.paneSec === "01 沿着距离向外找" && b2.footPos === "1 / 3" && b2.docNameCount === 1 && b2.minFont >= 12, { paneSec: b2.paneSec, footPos: b2.footPos, docNameCount: b2.docNameCount, minFont: b2.minFont });
  check("B 次要文字对比度 ≥4.5:1", b2.contrast.every((s) => s.ratio >= 4.5), b2.contrast);
  check("B 无横向溢出", b2.overflowX === 0, { overflowX: b2.overflowX });

  await ev(`document.querySelector('.side .toc a[data-target="s02-sub-1"]').click()`);
  await settle("#content");
  const bJump = await ev(`(() => { const el=document.getElementById("s02-sub-1"); const r=el.getBoundingClientRect(); return { headingTop:Math.round(r.top), firstSubTop:Math.round(document.getElementById("s01-sub-2").getBoundingClientRect().top), active:document.querySelector(".side .toc a.active")?.dataset.target, paneSec:document.getElementById("paneSec").textContent.trim(), footPos:document.getElementById("footPos").textContent.trim() }; })()`);
  check("B 目录点击第二个“小结”定位到第二节并同步页眉/进度", bJump.active === "s02-sub-1" && bJump.headingTop > 60 && bJump.headingTop < 110 && bJump.firstSubTop < 0 && bJump.paneSec === "02 沿着一条路走到底" && bJump.footPos === "2 / 3", bJump);
  await shot("b-after-jump.png");

  await ev(`document.querySelector('.side-foot .ibtn[data-panel="notes"]').click()`); await sleep(140);
  const bTab1 = await ev(`({ tocHidden:document.querySelector('.side .panel[data-panel="toc"]').hidden, notesHidden:document.querySelector('.side .panel[data-panel="notes"]').hidden, on:[...document.querySelectorAll(".side-foot .ibtn.on")].map(b=>b.dataset.panel), selected:document.querySelector('.side-foot .ibtn[data-panel="notes"]').getAttribute("aria-selected") })`);
  await shot("b-tab-notes.png");
  await ev(`document.querySelector('.side-foot .ibtn[data-panel="marks"]').click()`); await sleep(140);
  const bTab2 = await ev(`({ notesHidden:document.querySelector('.side .panel[data-panel="notes"]').hidden, marksHidden:document.querySelector('.side .panel[data-panel="marks"]').hidden, on:[...document.querySelectorAll(".side-foot .ibtn.on")].map(b=>b.dataset.panel) })`);
  await ev(`document.querySelector('.side-foot .ibtn[data-panel="toc"]').click()`); await sleep(140);
  const bTab3 = await ev(`({ tocHidden:document.querySelector('.side .panel[data-panel="toc"]').hidden, on:[...document.querySelectorAll(".side-foot .ibtn.on")].map(b=>b.dataset.panel) })`);
  check("B 侧栏三页签可切换并同步 aria-selected", bTab1.tocHidden && !bTab1.notesHidden && JSON.stringify(bTab1.on) === JSON.stringify(["notes"]) && bTab1.selected === "true" && bTab2.notesHidden && !bTab2.marksHidden && !bTab3.tocHidden && JSON.stringify(bTab3.on) === JSON.stringify(["toc"]), { notes: bTab1, marks: bTab2, toc: bTab3 });

  await ev(`document.getElementById("pinBtn").click()`); await sleep(200);
  const bCol = await ev(`({ sideDisplay:getComputedStyle(document.querySelector(".side")).display, openDisplay:getComputedStyle(document.getElementById("sideOpen")).display, pageLeft:Math.round(document.querySelector(".page").getBoundingClientRect().left), pinLabel:document.getElementById("pinBtn").getAttribute("aria-label") })`);
  await shot("b-collapsed.png");
  await ev(`document.getElementById("sideOpen").click()`); await sleep(200);
  const bExp = await ev(`({ sideWidth:Math.round(document.querySelector(".side").getBoundingClientRect().width), pageLeft:Math.round(document.querySelector(".page").getBoundingClientRect().left), openDisplay:getComputedStyle(document.getElementById("sideOpen")).display })`);
  check("B 侧栏可整体收起（正文回到整窗居中）并可展开", bCol.sideDisplay === "none" && bCol.openDisplay !== "none" && bCol.pageLeft === 320 && bExp.sideWidth === 300 && bExp.pageLeft === 470 && bExp.openDisplay === "none", { collapsed: bCol, expanded: bExp });

  await ev(`document.getElementById("setBtn").click()`); await sleep(160);
  const bSet = await ev(`(() => { const p=document.getElementById("setPop"); const r=p.getBoundingClientRect(); return { hidden:p.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom) }; })()`);
  await ev(`document.querySelector("#setPop .sw-grass").click()`); await sleep(140);
  const bSet2 = await ev(`({ paneBg:getComputedStyle(document.querySelector(".pane")).backgroundColor, sideBg:getComputedStyle(document.querySelector(".side")).backgroundColor })`);
  await ev(`document.querySelector("#setPop .sw-def").click()`); await sleep(120);
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`); await sleep(120);
  check("B 阅读设置只作用于正文，侧栏底色不变", !bSet.hidden && bSet.right <= 1320 && bSet.bottom <= 860 && bSet2.paneBg === "rgb(238, 243, 236)" && bSet2.sideBg === "rgb(246, 246, 245)", { pop: bSet, themed: bSet2 });

  await ev(`document.getElementById("menuBtn").click()`); await sleep(160);
  const bMenu = await ev(`(() => { const m=document.getElementById("docMenu"); const r=m.getBoundingClientRect(); return { hidden:m.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), names:[...m.querySelectorAll(".mi-name")].map(e=>e.textContent.trim()) }; })()`);
  await shot("b-doc-menu.png");
  check("B 文档菜单可从侧栏打开且落在窗口内", !bMenu.hidden && bMenu.right <= 1320 && bMenu.bottom <= 860 && bMenu.names.length === 4, bMenu);

  /* ───────────── 方案 C · 对照 ───────────── */
  await nav("parallel.html");
  const cL = await firstScreen("#contentL");
  const cR = await firstScreen("#contentR");
  const cRCode = await ev(`(() => { const b=document.querySelector("#contentR .code-block").getBoundingClientRect(); const s=document.getElementById("r-s02-sub-1").getBoundingClientRect(); return { codeBottom:Math.round(b.bottom), subTop:Math.round(s.top) }; })()`);
  check("C 左栏首屏露出标题、章节、正文、示意图与表格开头", cL.h1.top > 80 && cL.h1.top < 180 && cL.h2.top > 230 && cL.h2.top < 340 && cL.figure.bottom <= 823 && cL.tableHead.top < 823 && cL.firstRow.bottom <= 823 && cL.rows === 5 && cL.paras >= 3, { h1: cL.h1.top, h2: cL.h2.top, figBottom: cL.figure.bottom, tableHead: cL.tableHead.top, firstRowBottom: cL.firstRow.bottom });
  check("C 右栏首屏露出章节标题、正文、代码块与小结", cR.h2 && cR.h2.top > 60 && cR.h2.top < 120 && cR.paras >= 2 && cRCode.codeBottom < 823 && cRCode.subTop < 823, { h2: cR.h2, paras: cR.paras, code: cRCode });
  check("C 两栏均无横向溢出，正文 17px", cL.overflowX === 0 && cR.overflowX === 0 && cL.size === "17px" && cR.size === "17px", { left: { cpl: cL.cpl, overflowX: cL.overflowX }, right: { cpl: cR.cpl, overflowX: cR.overflowX } });
  const c2 = await ev(`(() => {
    const chrome=__chromeText();
    const div=document.getElementById("divider").getBoundingClientRect();
    return {
      leftW:Math.round(document.querySelector(".pane.left").getBoundingClientRect().width),
      rightW:Math.round(document.querySelector(".pane.right").getBoundingClientRect().width),
      dividerX:Math.round(div.left),
      grip:!!document.querySelector("#divider .grip"),
      paneSecL:document.getElementById("paneSecL").textContent.trim(),
      paneSecR:document.getElementById("paneSecR").textContent.trim(),
      footL:document.getElementById("footPosL").textContent.trim(),
      footR:document.getElementById("footPosR").textContent.trim(),
      docNameCount:chrome.filter(t=>t.includes("数据结构 · 06 图的遍历.md")).length,
      minFont:__minFont(".pane-head *, .pane-foot *"),
      contrast:__contrast([".pane-head .src-btn",".pane-head .pane-sec",".pane-head .src-tag",".pane-foot .foot-pos",".doc-meta",".sec-num",".data-table th"]),
      overflowX:document.documentElement.scrollWidth-innerWidth,
    };
  })()`);
  check("C 两栏各自页眉/页脚，分隔条居中可拖拽", c2.grip && c2.leftW === 738 && c2.rightW === 581 && c2.dividerX === 738 && c2.paneSecL === "01 沿着距离向外找" && c2.paneSecR === "02 沿着一条路走到底" && c2.footL === "1 / 3" && c2.footR === "2 / 3", { leftW: c2.leftW, rightW: c2.rightW, dividerX: c2.dividerX, paneSecL: c2.paneSecL, paneSecR: c2.paneSecR, footL: c2.footL, footR: c2.footR });
  check("C 文档名只出现一次，界面文字不小于 12px", c2.docNameCount === 1 && c2.minFont >= 12 && c2.overflowX === 0, { docNameCount: c2.docNameCount, minFont: c2.minFont, overflowX: c2.overflowX });
  check("C 次要文字对比度 ≥4.5:1", c2.contrast.every((s) => s.ratio >= 4.5), c2.contrast);

  await ev(`document.getElementById("tocBtnL").click()`); await sleep(160);
  const cTocL = await ev(`(() => { const p=document.getElementById("tocPopL"); const r=p.getBoundingClientRect(); return { hidden:p.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), items:p.querySelectorAll(".toc a").length }; })()`);
  await shot("c-toc-left.png");
  await ev(`document.querySelector('#tocPopL a[data-target="s02-sub-1"]').click()`);
  await settle("#contentL");
  const cJumpL = await ev(`({ leftTop:Math.round(document.getElementById("s02-sub-1").getBoundingClientRect().top), leftScroll:Math.round(document.getElementById("contentL").scrollTop), rightScroll:Math.round(document.getElementById("contentR").scrollTop), footL:document.getElementById("footPosL").textContent.trim(), footR:document.getElementById("footPosR").textContent.trim(), secL:document.getElementById("paneSecL").textContent.trim(), secR:document.getElementById("paneSecR").textContent.trim() })`);
  check("C 左栏目录跳转不影响右栏", !cTocL.hidden && cTocL.right <= 1320 && cTocL.items === 7 && cJumpL.leftScroll > 200 && cJumpL.rightScroll === 0 && cJumpL.footL === "2 / 3" && cJumpL.footR === "2 / 3" && cJumpL.secL === "02 沿着一条路走到底" && cJumpL.secR === "02 沿着一条路走到底", { pop: cTocL, jump: cJumpL });

  await ev(`document.getElementById("tocBtnR").click()`); await sleep(160);
  const cTocR = await ev(`(() => { const p=document.getElementById("tocPopR"); const r=p.getBoundingClientRect(); return { hidden:p.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), items:[...p.querySelectorAll(".toc a")].map(a=>a.textContent.trim()) }; })()`);
  await ev(`document.querySelector('#tocPopR a[data-target="r-s02-sub-1"]').click()`);
  await settle("#contentR");
  const cJumpR = await ev(`({ rightTop:Math.round(document.getElementById("r-s02-sub-1").getBoundingClientRect().top), rightScroll:Math.round(document.getElementById("contentR").scrollTop), leftScroll:Math.round(document.getElementById("contentL").scrollTop) })`);
  check("C 右栏目录只列本栏章节并独立跳转", !cTocR.hidden && cTocR.right <= 1320 && JSON.stringify(cTocR.items) === JSON.stringify(["02 沿着一条路走到底", "小结"]) && cJumpR.rightScroll > 50 && cJumpR.leftScroll > 200, { pop: cTocR, jump: cJumpR });

  const drag = async (pct) => {
    await ev(`(() => { const d=document.getElementById("divider"); const r=document.getElementById("app").getBoundingClientRect(); const mk=(t,x)=>d.dispatchEvent(new PointerEvent(t,{bubbles:true,clientX:x,clientY:420,pointerId:1,pointerType:"mouse",buttons:1})); mk("pointerdown",r.left+r.width*0.56); mk("pointermove",r.left+r.width*${pct}); mk("pointerup",r.left+r.width*${pct}); })()`);
    await sleep(140);
    return ev(`({ leftW:Math.round(document.querySelector(".pane.left").getBoundingClientRect().width), now:document.getElementById("divider").getAttribute("aria-valuenow") })`);
  };
  const cDrag1 = await drag(0.30);
  await shot("c-split-30.png");
  const cDrag2 = await drag(0.10);
  const cDrag3 = await drag(0.90);
  await run(`document.getElementById("divider").focus();document.getElementById("divider").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}));`); await sleep(120);
  const cKey = await ev(`({ leftW:Math.round(document.querySelector(".pane.left").getBoundingClientRect().width), now:document.getElementById("divider").getAttribute("aria-valuenow") })`);
  await drag(0.56);
  check("C 分隔条可拖拽并限制在 20%–80%，方向键可微调", cDrag1.now === "30" && Math.abs(cDrag1.leftW - 395) <= 2 && cDrag2.now === "20" && cDrag3.now === "80" && cKey.now === "78" && Math.abs(cKey.leftW - 1029) <= 2, { at30: cDrag1, at10: cDrag2, at90: cDrag3, key: cKey });

  await ev(`document.getElementById("setBtnR").click()`); await sleep(160);
  await run(`document.querySelector("#setPopR .inc").click();document.querySelector("#setPopR .inc").click();`); await sleep(140);
  const cSet = await ev(`({ right:getComputedStyle(document.querySelector("#contentR .sec p")).fontSize, left:getComputedStyle(document.querySelector("#contentL .sec p")).fontSize })`);
  await shot("c-right-font.png");
  await run(`document.querySelector("#setPopR .dec").click();document.querySelector("#setPopR .dec").click();document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));`); await sleep(140);
  check("C 每栏设置独立（右栏字号不影响左栏）", cSet.right === "19px" && cSet.left === "17px", cSet);

  await ev(`document.getElementById("srcBtn").click()`); await sleep(160);
  const cMenu = await ev(`(() => { const m=document.getElementById("docMenu"); const r=m.getBoundingClientRect(); return { hidden:m.hidden, right:Math.round(r.right), bottom:Math.round(r.bottom), names:[...m.querySelectorAll(".mi-name")].map(e=>e.textContent.trim()) }; })()`);
  await shot("c-doc-menu.png");
  check("C 文档菜单可从页眉打开且落在窗口内", !cMenu.hidden && cMenu.right <= 1320 && cMenu.bottom <= 860 && cMenu.names.length === 4, cMenu);

  const failed = results.filter((r) => !r.ok);
  fs.mkdirSync(path.join(root, "checks"), { recursive: true });
  fs.writeFileSync(path.join(root, "checks", "interaction-checks.json"), JSON.stringify({ ranAt: new Date().toISOString(), viewport: "1320x860", passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  console.log(`TOTAL ${results.length - failed.length}/${results.length} passed`);
  console.log("check shots:", checkDir);
  if (failed.length) process.exitCode = 1;
} finally {
  try { c?.close(); } catch {}
  try { killEdgeProfile(); } catch {}
  await sleep(700);
  try { server.close(); } catch {}
  for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(300); } }
}
