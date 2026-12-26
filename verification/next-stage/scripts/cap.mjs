// Screenshot helper for before/after comparisons on the real exe (1320x860).
import { connect } from "./cdp.mjs";
const [portS, out, action = ""] = process.argv.slice(2);
const port = Number(portS || 9333);
const c = await connect(port);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(1200);
if (action === "skipOnboarding") {
  await c.evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(x => /先逛逛/.test(x.textContent) && x.offsetParent!==null); if (b) b.click(); return !!b; })()`);
  await sleep(700);
} else if (action === "lastPage") {
  await c.evaluate(`(() => { const items=[...document.querySelectorAll('.side-item, .side-page')]; if(items[4]) items[4].click(); return items.length; })()`);
  await sleep(1500);
} else if (action === "home") {
  await c.evaluate(`(() => { const b=document.querySelector('.tb-brand') || [...document.querySelectorAll('button')].find(x => /首页/.test(x.textContent)); if(b) b.click(); return !!b; })()`);
  await sleep(700);
} else if (action === "find") {
  await c.evaluate(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x => /查找/.test(x.textContent) || /查找/.test(x.getAttribute('title')||'') || /查找/.test(x.getAttribute('aria-label')||'')); if(b) b.click(); return !!b; })()`);
  await sleep(300);
  await c.evaluate(`document.querySelector('.reader.is-active .find-input')?.focus()`);
  await c.insertText("晨雾散去");
  await sleep(500);
}
await c.screenshot(out);
console.log("saved", out);
c.close();