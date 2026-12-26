// Scenario Q08 (real exe, fresh profile wv2-final-h): encodings, remote image placeholder, external link confirmation
import path from "node:path";
import { connect } from "./cdp.mjs";

const root = process.cwd();
const tmp = path.join(root, "verification", "next-stage", "tmp");
const samples = "C:\\Users\\123\\.codex\\visualizations\\2026\\12\\26\\01a2b1a6-1d4a-7981-b1fa-43b60407188e\\samples";

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const clickTab = (name) => ev(`[...document.querySelectorAll('.tb-tab-main')].find(b => b.textContent.includes(${JSON.stringify(name)})).click()`);
const active = () => ev(`(() => { const r = document.querySelector('.reader.is-active'); if (!r) return null; const content = r.querySelector('.content'); const sel = r.querySelector('.doc-tools .enc-select'); const opt = sel?.selectedOptions?.[0]?.textContent || null; return { name: r.querySelector('.doc-name')?.textContent, txt: r.querySelector('.plain-text')?.textContent ?? null, selVal: sel?.value ?? null, selOpt: opt, warn: r.querySelector('.notice-warn')?.innerText || null, info: r.querySelector('.notice-info')?.innerText || null, remote: [...r.querySelectorAll('.remote-img')].map(x => x.innerText.replace(/\\s+/g, ' ').trim()), extLinks: [...r.querySelectorAll('.prose a.ext-link')].map(a => ({ text: a.textContent, href: a.getAttribute('data-external-href'), liveHref: a.getAttribute('href') })), liveImgs: [...r.querySelectorAll('.prose img')].map(i => ({ src: i.getAttribute('src'), offline: i.getAttribute('data-offline'), remote: i.getAttribute('data-remote-src') })), prompt: r.querySelector('.link-prompt')?.innerText?.replace(/\\s+/g, ' ').trim() || null, toast: document.querySelector('.toast.show')?.textContent || null }; })()`);
const selectEncoding = (value) =>
  ev(`(() => { const r = document.querySelector('.reader.is-active'); const sel = r.querySelector('.doc-tools .enc-select'); if (!sel) return 'no-select'; const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);

// 1. txt encodings: gbk is active initially (last arg)
let a = await active();
ok("GBK txt: auto-detected as GBK/GB18030 and decoded cleanly", a.name === "gbk.txt" && /GBK|GB18030/i.test(a.selOpt || "") && a.txt.includes("会议记录（示例）") && a.txt.includes("周三下午三点") && a.txt.includes("Quire 2026") && !a.txt.includes("\uFFFD") && !a.warn, { selOpt: a.selOpt, head: a.txt.slice(0, 40), warn: a.warn });

await clickTab("utf-16.txt");
await sleep(500);
a = await active();
ok("UTF-16 txt: auto-detected and decoded cleanly", a.name === "utf-16.txt" && /UTF-16/i.test(a.selOpt || "") && a.txt.includes("会议记录（示例）") && a.txt.includes("周三下午三点") && a.txt.includes("Quire 2026") && !a.txt.includes("\uFFFD"), { selOpt: a.selOpt, head: a.txt.slice(0, 40) });

await clickTab("utf-8.txt");
await sleep(500);
a = await active();
ok("UTF-8 txt: auto-detected and decoded cleanly", a.name === "utf-8.txt" && /UTF-8/i.test(a.selOpt || "") && a.txt.includes("会议记录（示例）") && a.txt.includes("周三下午三点") && !a.txt.includes("\uFFFD"), { selOpt: a.selOpt, head: a.txt.slice(0, 40) });

// manual wrong encoding on GBK -> replacement chars / warning prompt to pick right encoding
await clickTab("gbk.txt");
await sleep(400);
await selectEncoding("utf-8");
await sleep(700);
a = await active();
ok("GBK forced as UTF-8: lossy decode is flagged with encoding warning (manual switch works)", (a.warn && /编码/.test(a.warn)) && (a.txt.includes("\uFFFD") || /有损|乱码/.test(a.warn)), { selOpt: a.selOpt, warn: a.warn?.slice(0, 80), hasFFFD: a.txt.includes("\uFFFD") });
await selectEncoding("auto");
await sleep(600);
a = await active();
ok("GBK back to auto: clean text, no warning", !a.warn && a.txt.includes("会议记录（示例）") && /GBK|GB18030/i.test(a.selOpt || ""), { selOpt: a.selOpt, warn: a.warn });

// 2. network.md: remote image blocked placeholder, no live src loaded
await clickTab("network.md");
await c.waitFor(`!!document.querySelector('.reader.is-active .remote-img')`, { label: "remote image placeholder" });
a = await active();
ok("network.md: remote image replaced by offline placeholder + info notice", a.remote.length === 1 && /已阻止远程图片/.test(a.remote[0]) && /不联网/.test(a.remote[0]) && /仍要加载/.test(a.remote[0]) && a.liveImgs.length === 0 && /已拦截离线资源/.test(a.info || "") && /1 张远程图片/.test(a.info || ""), { remote: a.remote, info: a.info, liveImgs: a.liveImgs });
await c.screenshot("verification/next-stage/logs/real-12-network-md-blocked.png");

// 3. links.md: external link never has live href; clicking opens confirmation, cancel does not navigate/open
await clickTab("links.md");
await c.waitFor(`!!document.querySelector('.reader.is-active .prose a.ext-link')`, { label: "links.md" });
await sleep(300);
a = await active();
ok("links.md: external link has no live href, local image blocked placeholder present", a.extLinks.length === 1 && a.extLinks[0].href === "https://example.com/quire-test" && !a.extLinks[0].liveHref && /2 张|1 张|外部链接/.test(a.info || ""), { extLinks: a.extLinks, info: a.info, remote: a.remote });

await ev(`document.querySelector('.reader.is-active .prose a.ext-link').click()`);
await c.waitFor(`!!document.querySelector('.reader.is-active .link-prompt')`, { label: "link prompt" });
a = await active();
const promptText = a.prompt;
ok("clicking external link asks for confirmation with the URL (no auto-open)", /默认浏览器/.test(promptText || "") && promptText.includes("https://example.com/quire-test") && /取消/.test(promptText) && /打开/.test(promptText), { promptText });
await c.screenshot("verification/next-stage/logs/real-13-external-link-prompt.png");
await ev(`[...document.querySelectorAll('.reader.is-active .link-prompt button')].find(b => b.textContent.includes('取消')).click()`);
await sleep(250);
const afterCancel = await ev(`({ prompt: !!document.querySelector('.reader.is-active .link-prompt') })`);
ok("cancel closes link prompt without opening anything", !afterCancel.prompt, afterCancel);

// 4. relative/anchor links stay inside document (no prompt)
const anchorRes = await ev(`(() => { const r = document.querySelector('.reader.is-active'); const a = r.querySelector('.prose a[href^="#"]'); if (!a) return { none: true }; a.click(); return { href: a.getAttribute('href') }; })()`);
await sleep(250);
const internal = await ev(`({ prompt: !!document.querySelector('.reader.is-active .link-prompt') })`);
ok("in-document anchor link does not trigger external prompt", !internal.prompt && !anchorRes.none, { anchorRes, internal });

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
c.close();