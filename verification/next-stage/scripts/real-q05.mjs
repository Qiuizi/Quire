// Scenario Q05 (real exe, fresh profile wv2-final-g): multi-file cold start, tabs, single-instance, shortcuts, settings roundtrip
import path from "node:path";
import { spawn } from "node:child_process";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const exe = path.join(root, "target", "release", "quire.exe");
const samples = "C:\\Users\\123\\.codex\\visualizations\\2026\\12\\26\\01a2b1a6-1d4a-7981-b1fa-43b60407188e\\samples";

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const key = async (key, code, vk, modifiers = 0, shift = false) => {
  const mods = modifiers | (shift ? 8 : 0);
  const k = { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
  await c.send("Input.dispatchKeyEvent", k);
  await c.send("Input.dispatchKeyEvent", { ...k, type: "keyUp" });
};

const tabs = () => ev(`[...document.querySelectorAll('.tb-tab')].map(t => ({ name: t.querySelector('.tb-tab-name')?.textContent, active: t.classList.contains('active') }))`);
const activeReader = () => ev(`(() => { const r = document.querySelector('.reader.is-active'); if (!r) return null; const content = r.querySelector('.content'); return { name: r.querySelector('.doc-name')?.textContent, sub: r.querySelector('.doc-sub')?.textContent, pageInput: r.querySelector('.page-input')?.value, scrollTop: Math.round(content?.scrollTop ?? -1), maxScroll: content ? content.scrollHeight - content.clientHeight : 0, outline: [...r.querySelectorAll('.side-outline')].map(b => ({ text: b.textContent, active: b.classList.contains('active'), top: Math.round(b.getBoundingClientRect().top) })), prose: r.querySelector('.prose')?.innerText?.slice(0, 220), h: [...r.querySelectorAll('.prose h1, .prose h2')].map(h => ({ text: h.textContent, html: h.innerHTML.slice(0, 80), double: /  /.test(h.textContent) })), marks: r.querySelectorAll('.prose mark').length }; })()`);

let t = await tabs();
ok("cold start opens 4 files in order, last is active", t.length === 4 && t.map(x => x.name).join("|") === "walk.md|slides.pdf|club.docx|appendix.pdf" && t[3].active, t);

// switch to walk.md
await ev(`[...document.querySelectorAll('.tb-tab-main')].find(b => b.textContent.includes('walk.md')).click()`);
await c.waitFor(`document.querySelector('.reader.is-active .prose h1')`, { label: "walk.md prose" });
let r = await activeReader();
ok("click tab activates walk.md", r.name === "walk.md");
ok("outline lists 7 headings with cleaned text & duplicate 小结 kept", r.outline.length === 7 && r.outline.map(o => o.text).join("|") === "城市漫步笔记|第一章 山间|小结|第二章 湖畔|小结|休息地点|第三章 返程", r.outline.map(o => o.text));
ok("rendered headings: no double spaces, formatted 第三章 kept, no literal **", r.h.every(h => !h.double) && r.h.some(h => h.text === "第三章 返程" && /<strong>第三章<\/strong>/.test(h.html)) && !r.prose.includes("**"), r.h);
await c.screenshot("verification/next-stage/logs/real-10-walk-md-outline.png");

// click 2nd 小结 (outline index 4: 0 title, 1 ch1, 2 小结A, 3 ch2, 4 小结B) -> second h3 at top, B 标记 visible
await ev(`document.querySelectorAll('.reader.is-active .side-outline')[4].click()`);
await sleep(500);
const anchorInfo = await ev(`(() => { const r = document.querySelector('.reader.is-active'); const content = r.querySelector('.content'); const cr = content.getBoundingClientRect(); const hs = [...r.querySelectorAll('.prose h3')]; const h2nd = hs[1]; const markB = [...r.querySelectorAll('.prose strong')].find(s => s.textContent.includes('B 标记')); return { scrollTop: Math.round(content.scrollTop), active: [...r.querySelectorAll('.side-outline')].filter(b=>b.classList.contains('active')).map(b=>b.textContent), firstH3Top: hs[0] ? Math.round(hs[0].getBoundingClientRect().top - cr.top) : null, secondH3Top: h2nd ? Math.round(h2nd.getBoundingClientRect().top - cr.top) : null, secondH3Id: h2nd?.id, bMarkTop: markB ? Math.round(markB.getBoundingClientRect().top - cr.top) : null, aMarkTop: (() => { const m=[...r.querySelectorAll('.prose strong')].find(s => s.textContent.includes('A 标记')); return m ? Math.round(m.getBoundingClientRect().top - cr.top) : null; })() }; })()`);
ok("outline click 2nd 小结 scrolls to B section (not 小结A), B 标记 in view & active", anchorInfo.scrollTop > 500 && anchorInfo.secondH3Top === 20 && anchorInfo.secondH3Id === "h-小结-1" && anchorInfo.bMarkTop > 0 && anchorInfo.bMarkTop < 500 && (anchorInfo.aMarkTop === null || anchorInfo.aMarkTop < 0) && anchorInfo.active[0] === "小结", anchorInfo);
r = await activeReader();
await c.screenshot("verification/next-stage/logs/real-10-walk-md-outline.png");

// click 休息地点 setext heading
await ev(`document.querySelectorAll('.reader.is-active .side-outline')[5].click()`);
await sleep(400);
const restInfo = await ev(`(() => { const r = document.querySelector('.reader.is-active'); const content = r.querySelector('.content'); const h = [...r.querySelectorAll('.prose h1,.prose h2')].find(x => x.textContent.trim() === '休息地点'); return { active: [...r.querySelectorAll('.side-outline')].filter(b=>b.classList.contains('active')).map(b=>b.textContent), top: h ? Math.round(h.getBoundingClientRect().top - content.getBoundingClientRect().top) : null, scrollTop: Math.round(content.scrollTop) }; })()`);
ok("outline click 休息地点 (setext) locates heading near top & highlights it", restInfo.active[0] === "休息地点" && restInfo.top !== null && Math.abs(restInfo.top - 20) <= 2 && restInfo.scrollTop > 600, restInfo);

// find & mark
await ev(`[...document.querySelectorAll('.reader.is-active .doc-tools button')].find(b => b.textContent.includes('查找')).click()`);
await c.waitFor(`!!document.querySelector('.reader.is-active .find-input')`, { label: "find bar" });
await c.evaluate(`document.querySelector('.reader.is-active .find-input').focus()`);
await c.insertText("晨雾散去");
await c.waitFor(`/^1 \\/ \\d+$/.test(document.querySelector('.reader.is-active .find-count')?.textContent?.trim() || '')`, { label: "find count" });
let find1 = await ev(`({ count: document.querySelector('.reader.is-active .find-count').textContent.trim(), marks: document.querySelectorAll('.reader.is-active .prose mark').length, firstTop: Math.round(document.querySelector('.reader.is-active .prose mark')?.getBoundingClientRect().top ?? 0) })`);
await key("Enter", "Enter", 13);
await sleep(250);
let find2 = await ev(`({ count: document.querySelector('.reader.is-active .find-count').textContent.trim() })`);
ok("查找 highlights all matches and Enter moves to next", /^1 \/ 21$/.test(find1.count) && find1.marks === 21 && find2.count === "2 / 21", { find1, find2 });
await key("Escape", "Escape", 27);
await sleep(250);
const closed = await ev(`({ bar: !!document.querySelector('.reader.is-active .find-bar'), marks: document.querySelectorAll('.reader.is-active .prose mark').length })`);
ok("Esc closes find bar and clears marks", !closed.bar && closed.marks === 0, closed);

// scroll back to 2nd 小结 after find (find moved the view to the first match)
await ev(`document.querySelectorAll('.reader.is-active .side-outline')[4].click()`);
await sleep(400);

// scroll position preservation across tab switch
const beforeSwitch = await activeReader();
const walkScroll = beforeSwitch.scrollTop;
ok("walk.md scrolled away from top before switching", beforeSwitch.scrollTop > 500, { scrollTop: beforeSwitch.scrollTop });

// appendix tab: jump to page 5
await ev(`[...document.querySelectorAll('.tb-tab-main')].find(b => b.textContent.includes('appendix.pdf')).click()`);
await sleep(700);
await ev(`document.querySelectorAll('.reader.is-active .side-page')[4].click()`);
await sleep(800);
let ap = await activeReader();
ok("appendix.pdf page 5 set", ap.pageInput === "5" && ap.scrollTop > 1500, { pageInput: ap.pageInput, scrollTop: ap.scrollTop });

// switch back to walk.md via Ctrl+Tab? order: walk(0), slides(1), club(2), appendix(3 active). Ctrl+Tab wraps to index 0 walk.md
await key("Tab", "Tab", 9, 2);
await sleep(500);
t = await tabs();
r = await activeReader();
ok("Ctrl+Tab cycles to walk.md", t.find(x => x.active)?.name === "walk.md" && r.name === "walk.md", t);
ok("walk.md kept scroll position after switching away", Math.abs(r.scrollTop - walkScroll) <= 2 && r.scrollTop > 200, { before: walkScroll, after: r.scrollTop });

// switch to appendix via tab click, check state kept
await ev(`[...document.querySelectorAll('.tb-tab-main')].find(b => b.textContent.includes('appendix.pdf')).click()`);
await sleep(400);
ap = await activeReader();
ok("appendix.pdf kept page 5 & scroll when returning", ap.pageInput === "5" && ap.scrollTop > 1500 && Math.abs(ap.scrollTop - r.scrollTop) > 0, { pageInput: ap.pageInput, scrollTop: ap.scrollTop });

// home -> settings -> Esc returns home, tabs kept
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(300);
let homeState = await ev(`({ home: !!document.querySelector('.home'), tabs: document.querySelectorAll('.tb-tab').length, recentRows: [...document.querySelectorAll('.recent-row')].map(x => x.innerText.replace(/\\s+/g,' ').trim()) })`);
ok("home shows 3 presented recent docs (walk/club/appendix; unrendered slides.pdf not recorded), tabs kept", homeState.home && homeState.tabs === 4 && homeState.recentRows.length === 3 && /walk\.md/.test(homeState.recentRows.join(" ")) && /club\.docx/.test(homeState.recentRows.join(" ")) && /appendix\.pdf/.test(homeState.recentRows.join(" ")) && !/slides\.pdf/.test(homeState.recentRows.join(" ")), { rows: homeState.recentRows, tabs: homeState.tabs });
await c.screenshot("verification/next-stage/logs/real-11-home-recent.png");
await ev(`[...document.querySelectorAll('.home-head-actions button')].find(b => b.textContent.includes('默认打开方式')).click()`);
await c.waitFor(`!!document.querySelector('.ob')`, { label: "onboarding from home" });
const obState = await ev(`({ heading: document.querySelector('.ob-h1,.ob-h2')?.textContent, focused: document.activeElement?.id })`);
ok("home -> 默认打开方式 enters onboarding step 1 with heading focused", /欢迎使用 Quire/.test(obState.heading || "") && obState.focused === "ob-title", obState);
await key("Escape", "Escape", 27);
await sleep(400);
homeState = await ev(`({ home: !!document.querySelector('.home'), ob: !!document.querySelector('.ob'), tabs: document.querySelectorAll('.tb-tab').length })`);
ok("Esc from settings returns home, tabs intact", homeState.home && !homeState.ob && homeState.tabs === 4, homeState);

// click appendix tab from home -> returns with page 5
await ev(`[...document.querySelectorAll('.tb-tab-main')].find(b => b.textContent.includes('appendix.pdf')).click()`);
await sleep(400);
ap = await activeReader();
ok("home -> tab returns to appendix page 5 state", ap.name === "appendix.pdf" && ap.pageInput === "5" && ap.scrollTop > 1500, { pageInput: ap.pageInput, scrollTop: ap.scrollTop });

// Ctrl+W closes active (appendix), active becomes neighbor (club.docx)
await key("w", "KeyW", 87, 2);
await sleep(400);
t = await tabs();
const afterClose = await activeReader();
ok("Ctrl+W closes active tab and activates neighbor", t.length === 3 && !t.some(x => x.name === "appendix.pdf") && afterClose.name === "club.docx", { tabs: t, active: afterClose?.name });

// single-instance with relative path resolved against caller cwd
const child = spawn(exe, ["memo.pdf"], { cwd: samples, detached: false, stdio: "ignore" });
child.on("error", (e) => console.log("spawn err", e.message));
await sleep(2500);
t = await tabs();
const psCount = (await ev(`1`)) && 1;
ok("second instance (relative path memo.pdf) opens in existing window as new tab", t.some(x => x.name === "memo.pdf") && t.length === 4, t);
const activeName = (await activeReader())?.name;
ok("second instance file becomes active", activeName === "memo.pdf", { activeName });

// Ctrl+W on memo.pdf returns to neighbor, then open appendix via second instance with absolute path
await key("w", "KeyW", 87, 2);
await sleep(300);
ok("close second-instance tab works", (await tabs()).length === 3);

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
c.close();