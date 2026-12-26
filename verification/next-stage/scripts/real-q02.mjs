// Q02 verification (real exe, profile wv2-final-q02b): the app was started empty, then README.md was opened through the REAL native Windows file picker (uia-open-dialog.ps1).
// This script starts from that state and additionally checks second-instance argv forwarding, recent list, and a .markdown alias file.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const exe = path.join(root, "target", "release", "quire.exe");
const tmp = path.join(root, "verification", "next-stage", "tmp");
const alias = path.join(tmp, "q02-alias.markdown");
fs.writeFileSync(alias, "# 别名附录\n\n这是通过 .markdown 别名打开的文档，含中文正文。\n\n## 第一节\n\n内容 A。\n", "utf8");

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const spawnSecond = (file) => spawn(exe, [file], { detached: false, stdio: "ignore", cwd: root });
const state = () =>
  ev(`(() => {
    const r = document.querySelector('.reader.is-active');
    return {
      home: !!document.querySelector('.home'),
      failure: !!document.querySelector('.recovery-card, .recovery-view'),
      tabs: [...document.querySelectorAll('.tb-tab')].map(t => ({ name: t.querySelector('.tb-tab-name')?.textContent, active: t.classList.contains('active') })),
      name: r?.querySelector('.doc-name')?.textContent || null,
      sub: r?.querySelector('.doc-sub')?.textContent || null,
      prose: r?.querySelector('.prose')?.innerText?.slice(0, 400) || null,
      text: r?.querySelector('.plain-text')?.textContent?.slice(0, 120) || null,
      outline: [...(r?.querySelectorAll('.side-outline') || [])].map(b => b.textContent.trim()),
      recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(x => ({ name: x.name, dir: x.dir, kind: x.kind, position: x.position })),
      rows: [...document.querySelectorAll('.recent-row')].map(x => ({ name: x.querySelector('.recent-name')?.textContent, dir: x.querySelector('.recent-dir')?.textContent?.trim() })),
    };
  })()`);
const wait = async (label, pred, timeout = 10000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await state();
    if (pred(last)) return last;
    await sleep(150);
  }
  console.log("wait timeout", label, JSON.stringify(last));
  return last;
};

// 1. README.md opened through the native Windows picker
let s = await wait("README active", (x) => x.name === "README.md" && !!x.prose);
ok("real native Windows file picker opened project README.md as the only tab", s.tabs.length === 1 && s.tabs[0].name === "README.md" && s.tabs[0].active && s.name === "README.md" && !s.failure, { tabs: s.tabs, sub: s.sub });
ok("README renders UTF-8 Chinese cleanly (no replacement chars) and shows expected headings", /Quire/.test(s.prose || "") && /现在能做什么/.test(s.prose || "") && !/\uFFFD/.test(s.prose || ""), { head: (s.prose || "").slice(0, 140) });
ok("README outline contains Chinese headings from the real file", s.outline.length >= 8 && s.outline.includes("现在能做什么") && s.outline.includes("第三方依赖许可"), { count: s.outline.length, outline: s.outline });
ok("README recorded in recent list with its real directory", s.recent.length === 1 && s.recent[0].name === "README.md" && path.resolve(s.recent[0].dir) === path.resolve(root) && s.recent[0].kind === "md", s.recent);
await c.screenshot("verification/next-stage/logs/real-20-q02-readme-native.png");

// 2. Second instance with README.md path forwards to running app (same path refreshes in place, no duplicate tab)
spawnSecond(path.join(root, "README.md"));
await sleep(1800);
s = await wait("README refreshed via second instance", (x) => x.name === "README.md" && !x.failure);
ok("second instance with README.md forwards to running instance without duplicating tab/recent", s.tabs.length === 1 && s.tabs[0].name === "README.md" && s.tabs[0].active && s.prose && /现在能做什么/.test(s.prose) && s.recent.filter(x => x.name === "README.md").length === 1, { tabs: s.tabs, recent: s.recent.map(x => x.name) });

// 3. .markdown alias file via second instance
spawnSecond(alias);
s = await wait("alias .markdown active", (x) => x.name === "q02-alias.markdown" && !!x.prose);
ok(".markdown alias opens as Markdown (kind md) with Chinese content and outline", s.tabs.length === 2 && s.tabs.map(t => t.name).join("|") === "README.md|q02-alias.markdown" && s.tabs[1].active && /Markdown/.test(s.sub || "") && /别名附录/.test(s.prose || "") && /这是通过 \.markdown 别名打开的文档/.test(s.prose || "") && s.outline.join("|") === "别名附录|第一节" && !s.failure, { tabs: s.tabs, sub: s.sub, outline: s.outline, head: (s.prose || "").slice(0, 80) });
ok("recent list now has alias first then README, both with real dirs", s.recent.length === 2 && s.recent[0].name === "q02-alias.markdown" && s.recent[1].name === "README.md" && s.recent.every(x => path.resolve(x.dir) === path.resolve(tmp) || path.resolve(x.dir) === path.resolve(root)), s.recent);
await c.screenshot("verification/next-stage/logs/real-21-q02-alias-markdown.png");

// 4. Home recent rows show both
await ev(`document.querySelector('.tb-brand').click()`);
await sleep(400);
s = await state();
ok("home recent list shows README.md and the .markdown alias with their directories", s.home && s.rows.length === 2 && s.rows[0].name === "q02-alias.markdown" && s.rows[1].name === "README.md" && /Quire/i.test(s.rows[1].dir) && /next-stage/.test(s.rows[0].dir), { rows: s.rows });
await c.screenshot("verification/next-stage/logs/real-22-q02-home-recent.png");

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
c.close();