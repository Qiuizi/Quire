// Scenario Q06 (real exe, fresh profile wv2-final-err): recovery cards, moved file, recent hygiene, long Chinese names / same basename different dirs, max 6.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const exe = path.join(root, "target", "release", "quire.exe");
const tmp = path.join(root, "verification", "next-stage", "tmp");
const samples = "C:\\Users\\123\\.codex\\visualizations\\2026\\12\\26\\01a2b1a6-1d4a-7981-b1fa-43b60407188e\\samples";
const longName = "城市漫步读书会年度总结与下一年度阅读计划-含附录与索引-最终版.md";

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const spawnSecond = (file) => spawn(exe, [file], { detached: false, stdio: "ignore", cwd: root });

const card = () =>
  ev(`(() => {
    const v = document.querySelector('.recovery-view');
    if (!v) return null;
    const diag = v.querySelector('.recovery-diag');
    return {
      title: v.querySelector('.recovery-title')?.textContent?.trim(),
      reason: v.querySelector('.recovery-reason')?.textContent?.trim(),
      extra: v.querySelector('.recovery-extra')?.textContent?.trim() || null,
      others: [...v.querySelectorAll('.recovery-others li')].map(li => ({ name: li.querySelector('.ro-name')?.textContent, msg: li.querySelector('.ro-msg')?.textContent })),
      buttons: [...v.querySelectorAll('.recovery-actions button')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled })),
      diagOpen: diag?.open ?? null,
      diagText: diag?.innerText?.replace(/\\s+/g, ' ').trim().slice(0, 300) || null,
      focused: document.activeElement?.className || null,
    };
  })()`);
const view = () =>
  ev(`(() => ({
    recovery: !!document.querySelector('.recovery-view'),
    home: !!document.querySelector('.home'),
    activeDoc: document.querySelector('.reader.is-active .doc-name')?.textContent || null,
    tabs: [...document.querySelectorAll('.tb-tab-name')].map(x => x.textContent),
    recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(x => ({ name: x.name, dir: x.dir, position: x.position, at: x.at })),
    rows: [...document.querySelectorAll('.recent-row')].map(r => ({ name: r.querySelector('.recent-name')?.textContent, dir: r.querySelector('.recent-dir')?.textContent?.trim(), pos: r.querySelector('.recent-pos')?.textContent, time: r.querySelector('.recent-time')?.textContent })),
    count: document.querySelector('.recent-count')?.textContent || null,
  }))()`);
const waitView = async (label, pred, timeout = 12000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await view();
    if (pred(last)) return last;
    await sleep(150);
  }
  console.log("waitView timeout", label, JSON.stringify(last));
  return last;
};

// A. Cold start batch: before.pdf (ok) + draft.docx (corrupt async) + legacy.doc (unsupported) + broken.pdf (invalid PDF).
// (Non-existent CLI arguments are ignored by the backend's args filter; missing/moved files are covered via recent entry below.)
let v = await waitView("batch recovery", (x) => x.recovery);
let cd = await card();
ok("cold-start batch shows ONE recovery card listing every failed file (corrupt docx primary + legacy.doc + broken.pdf), nothing hidden", !!cd && cd.title === "「draft.docx」打不开" && cd.buttons.length === 3 && /还有 2 个文件/.test(cd.extra || "") && cd.others.length === 2 && cd.others.some(o => o.name === "legacy.doc" && /暂不支持/.test(o.msg || "")) && cd.others.some(o => o.name === "broken.pdf" && /不是有效的 PDF/.test(o.msg || "")), { title: cd?.title, extra: cd?.extra, others: cd?.others, buttons: cd?.buttons });
ok("recovery card explains reason, shows retry/pick/back, diagnostics collapsed", !!cd.reason && cd.buttons.length === 3 && cd.buttons.some(b => b.text.includes("重试")) && cd.buttons.some(b => b.text.includes("另选文件")) && cd.buttons.some(b => b.text.includes("返回")) && cd.diagOpen === false, { reason: cd.reason.slice(0, 120), buttons: cd.buttons, diagOpen: cd.diagOpen, extra: cd.extra });
ok("recovery heading receives focus", cd.focused === "recovery-title", { focused: cd.focused });
await ev(`document.querySelector('.recovery-diag summary').click()`);
await sleep(150);
cd = await card();
ok("诊断信息 expands with path/type/time/error", cd.diagOpen === true && /路径/.test(cd.diagText || "") && /错误详情/.test(cd.diagText || "") && /识别类型/.test(cd.diagText || ""), { diagText: cd.diagText });
v = await view();
ok("failed cold-start files do not create tabs; successful before.pdf remains open", v.tabs.length === 1 && v.tabs[0] === "before.pdf", { tabs: v.tabs, recent: v.recent });
ok("failed cold-start files are never recorded in recent list", v.recent.every((r) => r.name === "before.pdf"), v.recent);
await c.screenshot("verification/next-stage/logs/real-17-recovery-batch.png");
await ev(`[...document.querySelectorAll('.recovery-actions button')].find(b => b.textContent.includes('返回')).click()`);
await sleep(600);
v = await view();
ok("返回上一个文档 restores readable before.pdf", !v.recovery && v.activeDoc === "before.pdf", { activeDoc: v.activeDoc, tabs: v.tabs });
ok("recent records only the presented document (before.pdf) once visible, no failed/unknown entries", v.recent.length === 1 && v.recent[0].name === "before.pdf", v.recent);

// B. Broken/invalid PDF via second instance
spawnSecond(path.join(tmp, "broken.pdf"));
v = await waitView("broken pdf recovery", (x) => x.recovery);
cd = await card();
v = await view();
ok("invalid PDF shows recovery card with clear reason, keeps readable tab", !!cd && cd.title === "「broken.pdf」打不开" && !!cd.reason && v.tabs.length === 1 && v.tabs[0] === "before.pdf" && cd.buttons.some(b => b.text.includes("返回上一个文档")), { title: cd?.title, reason: cd?.reason, tabs: v.tabs });
ok("invalid PDF is not added to recent list", v.recent.length === 1 && v.recent[0].name === "before.pdf", v.recent);
await c.screenshot("verification/next-stage/logs/real-18-recovery-broken-pdf.png");
await ev(`[...document.querySelectorAll('.recovery-actions button')].find(b => b.textContent.includes('返回')).click()`);
await sleep(350);
v = await view();
ok("back from invalid PDF returns to before.pdf", !v.recovery && v.activeDoc === "before.pdf");

// C. Unsupported legacy .doc via second instance
spawnSecond(path.join(samples, "legacy.doc"));
v = await waitView("legacy doc recovery", (x) => x.recovery);
cd = await card();
v = await view();
ok("unsupported .doc shows recovery card explaining unsupported format", !!cd && /legacy\.doc/.test(cd.title || "") && /(暂不支持|不支持|旧版)/.test(cd.reason || "") && v.recent.length === 1, { title: cd?.title, reason: cd?.reason, recent: v.recent });
await ev(`[...document.querySelectorAll('.recovery-actions button')].find(b => b.textContent.includes('返回')).click()`);
await sleep(350);

// D. Moved file: open moved-doc.pdf, move it on disk, open from recent -> failure; retry after restoring -> success
const moved = path.join(tmp, "moved-doc.pdf");
const renamed = path.join(tmp, "moved-doc-renamed.pdf");
spawnSecond(moved);
v = await waitView("moved-doc opened", (x) => x.activeDoc === "moved-doc.pdf" && !x.recovery);
ok("moved-doc.pdf opens normally first", v.activeDoc === "moved-doc.pdf" && v.recent[0]?.name === "moved-doc.pdf" && v.recent.length === 2, v.recent);
await sleep(600);
fs.renameSync(moved, renamed);
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(350);
v = await view();
ok("home lists before.pdf and moved-doc.pdf; meaningless 读至 0% is not shown (type/size instead)", v.home && v.rows.length === 2 && v.rows.some(r => r.name === "moved-doc.pdf" && /PDF 文档/.test(r.pos || "") && !/读至/.test(r.pos || "")) && v.rows.every(r => !/读至\s*0%/.test(r.pos || "")), v.rows);
const recentBeforeFail = JSON.stringify(v.recent);
await ev(`[...document.querySelectorAll('.recent-row')].find(r => r.querySelector('.recent-name')?.textContent === 'moved-doc.pdf').querySelector('.recent-main').click()`);
v = await waitView("moved failure", (x) => x.recovery);
cd = await card();
ok("moved file from recent shows recovery card with 'not found/moved' reason", !!cd && cd.title === "「moved-doc.pdf」打不开" && /(找不到|不存在|移动|删除)/.test(cd.reason || ""), { title: cd?.title, reason: cd?.reason });
ok("failed re-open does not reorder or pollute recent records", JSON.stringify(v.recent) === recentBeforeFail, { before: JSON.parse(recentBeforeFail).map(x => x.name), after: v.recent.map(x => x.name) });
// retry while still missing -> stays failed
await ev(`[...document.querySelectorAll('.recovery-actions button')].find(b => b.textContent.includes('重试')).click()`);
await sleep(800);
cd = await card();
ok("retry while file still missing keeps recovery card", !!cd && cd.title === "「moved-doc.pdf」打不开", { title: cd?.title });
// restore file then retry -> opens
fs.copyFileSync(renamed, moved);
await ev(`[...document.querySelectorAll('.recovery-actions button')].find(b => b.textContent.includes('重试')).click()`);
v = await waitView("retry success", (x) => !x.recovery && x.activeDoc === "moved-doc.pdf", 10000);
ok("retry after restoring the file opens it (new snapshot, replaces tab)", !v.recovery && v.activeDoc === "moved-doc.pdf" && v.tabs.filter(t => t === "moved-doc.pdf").length === 1, { activeDoc: v.activeDoc, tabs: v.tabs });
await sleep(700);
// go home, remove single recent, verify original file still exists
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(300);
v = await view();
const firstRowName = v.rows[0]?.name;
await ev(`document.querySelector('.recent-remove').click()`);
await sleep(300);
v = await view();
ok("removing a single recent record removes only that row, file stays on disk", v.rows.length === 1 && !v.rows.some(r => r.name === firstRowName) && fs.existsSync(moved) && fs.existsSync(path.join(samples, "before.pdf")), { removed: firstRowName, rows: v.rows.map(r => r.name) });

// E. Clear all: cancel, auto-timeout, confirm
await ev(`[...document.querySelectorAll('.recent-head-actions button')].find(b => b.textContent.trim() === '清空记录').click()`);
await sleep(200);
let confirm = await ev(`({ confirm: [...document.querySelectorAll('.recent-head-actions button')].map(b => b.textContent.trim()), note: document.querySelector('.recent-note')?.textContent || null })`);
ok("清空记录 asks for confirmation and notes records-only", confirm.confirm.some(t => t.startsWith("确认清空 1 条记录")) && confirm.confirm.includes("取消") && /不会删除原文件/.test(confirm.note || ""), confirm);
await ev(`[...document.querySelectorAll('.recent-head-actions button')].find(b => b.textContent.trim() === '取消').click()`);
await sleep(200);
v = await view();
ok("cancel keeps recent record", v.rows.length === 1);
await ev(`[...document.querySelectorAll('.recent-head-actions button')].find(b => b.textContent.trim() === '清空记录').click()`);
await sleep(4500);
const afterTimeout = await ev(`({ hasConfirm: [...document.querySelectorAll('.recent-head-actions button')].some(b => b.textContent.includes('确认清空')), rows: document.querySelectorAll('.recent-row').length })`);
ok("clear confirmation auto-cancels after 4s", !afterTimeout.hasConfirm && afterTimeout.rows === 1, afterTimeout);
await ev(`[...document.querySelectorAll('.recent-head-actions button')].find(b => b.textContent.trim() === '清空记录').click()`);
await sleep(200);
await ev(`[...document.querySelectorAll('.recent-head-actions button')].find(b => b.textContent.startsWith('确认清空')).click()`);
await sleep(350);
v = await view();
ok("confirm clear empties recent list & storage, shows empty state", v.rows.length === 0 && v.recent.length === 0 && (await ev(`!!document.querySelector('.recent-empty')`)), { recent: v.recent });

// F. Long Chinese filename, same basename in two directories
spawnSecond(path.join(tmp, "dirA", longName));
await waitView("dirA long name", (x) => x.activeDoc === longName && !x.recovery);
await sleep(700);
spawnSecond(path.join(tmp, "dirB", longName));
await waitView("dirB long name", (x) => x.activeDoc === longName && !x.recovery);
await sleep(700);
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(400);
v = await view();
const longInfo = await ev(`(() => { const rows = [...document.querySelectorAll('.recent-row')]; return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, rowRects: rows.map(r => Math.round(r.getBoundingClientRect().width)), cardW: Math.round(document.querySelector('.home-inner, .home').getBoundingClientRect().width), names: rows.map(r => { const n = r.querySelector('.recent-name'); const cs = getComputedStyle(n); return { text: n.textContent, overflow: cs.overflow, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace, scrollW: n.scrollWidth, clientW: n.clientWidth }; }), dirs: rows.map(r => r.querySelector('.recent-dir')?.textContent?.trim()) }; })()`);
ok("same long Chinese basename from two dirs shows 2 distinct rows with different dirs (latest first)", v.rows.length === 2 && v.rows[0].name === longName && v.rows[1].name === longName && v.rows[0].dir !== v.rows[1].dir && /dirB/.test(longInfo.dirs[0]) && /dirA/.test(longInfo.dirs[1]), { rows: v.rows.map(r => r.dir), dirs: longInfo.dirs });
ok("long Chinese names do not overflow page; ellipsis/wrap handled in row", !longInfo.overflowX && longInfo.names.every(n => n.overflow === "hidden" && n.textOverflow === "ellipsis"), longInfo.names);
await c.screenshot("verification/next-stage/logs/real-19-home-long-chinese.png");

// G. Max 6 recent entries (open 6 more successful docs, oldest evicted)
const extra = ["slides.pdf", "appendix.pdf", "club.pptx", "club.xlsx", "club.docx", "utf-8.txt"].map(n => path.join(samples, n));
for (const f of extra) {
  spawnSecond(f);
  await waitView("extra " + path.basename(f), (x) => x.activeDoc === path.basename(f) && !x.recovery, 12000);
  await sleep(500);
}
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(400);
v = await view();
ok("recent list is capped at 6 entries (满列表)", v.rows.length === 6 && v.count === "6 / 6" && v.recent.length === 6, { count: v.count, rows: v.rows.map(r => r.name), recent: v.recent.map(r => r.name) });
ok("oldest entries (dirA/dirB long name) were evicted when exceeding 6", !v.rows.some(r => r.name === longName), v.rows.map(r => r.name));

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
c.close();