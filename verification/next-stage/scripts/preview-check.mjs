// Browser-preview checks (static dist/ served locally, headless Edge, NO Tauri): Q07 simulated four default-app states + clear preview badge; Q08 PDF needs desktop notice.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const dist = path.join(root, "dist");
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const edgeProfile = path.join(root, "verification", "next-stage", "edge-preview-profile");
const port = 9444;
const webPort = 18765;
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon" };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || "/").split("?")[0]);
  let file = path.join(dist, u === "/" ? "index.html" : u);
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, "index.html");
  res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(webPort, "127.0.0.1", r));

fs.rmSync(edgeProfile, { recursive: true, force: true });
const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--remote-debugging-port=${port}`, "--window-size=1320,860", `--user-data-dir=${edgeProfile}`, `http://127.0.0.1:${webPort}/`], { stdio: "ignore", detached: false });

const c = await connect(port);
const ev = (s) => c.evaluate(s);
await c.waitFor(`!!document.querySelector('.ob-step, .home, .reader')`, { label: "preview app ready", timeout: 15000 });
await sleep(400);

// ---- Q07 preview: simulated four states ----
let ob = await ev(`({ ob: !!document.querySelector('.ob-step'), badge: document.querySelector('.tb-preview-badge')?.textContent || null, kicker: document.querySelector('.ob-kicker')?.textContent || null })`);
ok("preview clearly marked as simulated (titlebar badge + onboarding)", ob.ob && /浏览器预览 · 模拟数据/.test(ob.badge || ""), ob);
// Step 1 -> Start setup -> step 2
await ev(`[...document.querySelectorAll('.ob-actions button')].find(b => b.textContent.includes('开始设置')).click()`);
await sleep(400);
let step2 = await ev(`({ kicker: document.querySelector('.ob-kicker')?.textContent, pbadge: document.querySelector('.preview-badge')?.textContent || null, txts: [...document.querySelectorAll('.tt')].map(b => b.innerText.replace(/\\s+/g,' ').trim()) })`);
ok("preview step 2 marks simulated data and shows other vs unset initial states", /2 \/ 4/.test(step2.kicker || "") && /浏览器预览 · 以下默认应用名是模拟数据/.test(step2.pbadge || "") && step2.txts.some(t => /PDF/.test(t) && /模拟当前：Microsoft Edge/.test(t)) && step2.txts.some(t => /PPTX/.test(t) && /模拟当前：未设置/.test(t)) && step2.txts.some(t => /Markdown/.test(t) && /模拟当前：未设置/.test(t)) && step2.txts.some(t => /Excel/.test(t) && /模拟当前：Microsoft Excel/.test(t)), { pbadge: step2.pbadge, txts: step2.txts });
await ev(`[...document.querySelectorAll('.ob-actions button')].find(b => b.textContent.includes('继续')).click()`);
await sleep(500);
const stepSnap = () => ev(`({ kicker: document.querySelector('.ob-kicker')?.textContent, pbadge: document.querySelector('.preview-badge')?.textContent || null, rows: [...document.querySelectorAll('.status-row')].map(r => ({ cls: r.className, name: r.querySelector('.status-name')?.textContent?.trim(), cur: r.querySelector('.status-current')?.textContent?.trim(), chip: r.querySelector('.status-chip')?.textContent?.trim() })), overall: document.querySelector('.ob-overall')?.innerText?.replace(/\\s+/g, ' ').trim() || null, buttons: [...document.querySelectorAll('.ob-register-box button, .ob-actions button')].map(b => ({ text: b.textContent.replace(/\\s+/g,' ').trim(), disabled: b.disabled })) })`);
let s3 = await stepSnap();
ok("preview step 3: other (PDF/DOCX) and unset (PPTX/MD) rendered as simulated states; nothing auto-registered", /浏览器预览 · 模拟流程/.test(s3.pbadge || "") && s3.rows.length === 4 && s3.rows.some(r => /state-other/.test(r.cls) && /PDF/.test(r.name) && /模拟：当前 Microsoft Edge/.test(r.cur) && /由其他应用打开/.test(r.chip)) && s3.rows.some(r => /state-other/.test(r.cls) && /Word 文档\.docx/.test(r.name) && /WPS Office/.test(r.cur)) && s3.rows.some(r => /state-unset/.test(r.cls) && /演示文稿\.pptx/.test(r.name) && /模拟：当前 未设置/.test(r.cur) && /未设置默认应用/.test(r.chip)) && s3.rows.some(r => /state-unset/.test(r.cls) && /Markdown\.md/.test(r.name) && /模拟：当前 未设置/.test(r.cur)) && /未设置/.test(s3.overall || "") && s3.buttons.some(b => /模拟登记（仅预览）/.test(b.text) && !b.disabled), { pbadge: s3.pbadge, rows: s3.rows, overall: s3.overall, buttons: s3.buttons });
// Simulate register -> registered state
await ev(`[...document.querySelectorAll('.ob-register-box button')].find(b => b.textContent.includes('模拟登记')).click()`);
await sleep(700);
s3 = await stepSnap();
ok("preview step 3: after 模拟登记 all four become registered (待设为默认), chip updated, preview only", s3.rows.length === 4 && s3.rows.every(r => /state-registered/.test(r.cls) && /已登记 · 待设为默认/.test(r.chip) && /模拟：当前/.test(r.cur)) && s3.buttons.some(b => /已模拟登记/.test(b.text) && b.disabled) && s3.buttons.some(b => /模拟设为默认（仅预览）/.test(b.text) && !b.disabled), { rows: s3.rows, overall: s3.overall, buttons: s3.buttons });
// Simulate adopt -> quire / done state
await ev(`[...document.querySelectorAll('.ob-register-box button')].find(b => b.textContent.includes('模拟设为默认')).click()`);
await sleep(700);
s3 = await stepSnap();
ok("preview step 3: after 模拟设为默认 all four become Quire / 已完成", s3.rows.length === 4 && s3.rows.every(r => /state-quire/.test(r.cls) && /Quire/.test(r.cur) && /已设为默认/.test(r.chip)) && /已完成/.test(s3.overall || "") && /模拟：已接管 4 项，全部设为 Quire 默认/.test(s3.overall || ""), { rows: s3.rows, overall: s3.overall });
await c.screenshot("verification/next-stage/logs/preview-q07-step3-done.png");

// ---- Q08 preview: PDF needs desktop notice ----
// exit onboarding via a clean reload + skip to home (preview localStorage only)
await ev(`localStorage.setItem('quire.onboarded.v1','1'); location.reload(); true`);
await c.waitFor(`!!document.querySelector('.home')`, { label: "preview home after reload", timeout: 15000 });
await sleep(300);
const home = await ev(`({ home: !!document.querySelector('.home'), badge: document.querySelector('.tb-preview-badge')?.textContent || null, pill: document.querySelector('.preview-pill')?.textContent || null })`);
ok("preview home marked as simulated (titlebar badge + home pill)", home.home && /浏览器预览 · 模拟数据/.test(home.badge || "") && /浏览器预览 · 模拟数据/.test(home.pill || ""), home);
const dropped = await ev(`(() => {
  const bytes = new Uint8Array([0x25,0x50,0x44,0x46,0x2d,0x31,0x2e,0x37,0x0a,0x25,0xe2,0xe3,0xcf,0xd3,0x0a]);
  const file = new File([bytes], 'preview-sample.pdf', { type: 'application/pdf' });
  const dt = new DataTransfer(); dt.items.add(file);
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  return dt.files.length;
})()`);
await sleep(800);
const pdfState = await ev(`(() => { const r = document.querySelector('.reader.is-active'); const card = r?.querySelector('.state-card'); return { name: r?.querySelector('.doc-name')?.textContent || null, card: card?.innerText?.replace(/\\s+/g, ' ').trim() || null, hasPdfView: !!r?.querySelector('.pdf-stack'), tabs: [...document.querySelectorAll('.tb-tab-name')].map(x => x.textContent) }; })()`);
ok("preview opening a PDF shows explicit 'PDF 需要在 Windows 桌面版中查看' notice instead of blank/broken page", dropped >= 1 && pdfState.name === "preview-sample.pdf" && /PDF 需要在 Windows 桌面版中查看/.test(pdfState.card || "") && /浏览器预览（模拟数据），不渲染 PDF/.test(pdfState.card || "") && /桌面版内置离线渲染引擎/.test(pdfState.card || "") && !pdfState.hasPdfView, pdfState);
await c.screenshot("verification/next-stage/logs/preview-q08-pdf-notice.png");

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
try { c.close(); } catch { /* ignore */ }
try { browser.kill(); } catch { /* ignore */ }
server.close();
await sleep(300);
try { fs.rmSync(edgeProfile, { recursive: true, force: true }); } catch { /* Edge may still hold locks briefly */ }
process.exit(0);