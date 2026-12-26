// Q02 step A: on a fresh real-exe profile, skip onboarding and click the visible 打开文件 button to raise the native Windows file picker.
import { connect } from "./cdp.mjs";
const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (s) => c.evaluate(s);
// wait app ready
for (let i = 0; i < 60; i++) {
  const ready = await ev(`!!document.querySelector('.ob-step, .home, .reader')`);
  if (ready) break;
  await sleep(250);
}
const ob = await ev(`!!document.querySelector('.ob-step')`);
if (ob) {
  const skipped = await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('先逛逛')); if(!b) return false; b.click(); return true; })()`);
  console.log("onboarding skipped via 先逛逛:", skipped);
  await sleep(600);
}
const before = await ev(`({ home: !!document.querySelector('.home'), empty: !!document.querySelector('.recent-empty'), ob: !!document.querySelector('.ob-step') })`);
console.log("before click:", JSON.stringify(before));
const clicked = await ev(`(() => {
  const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null && /打开文件/.test(b.textContent));
  if (!btns.length) return 'NOT_FOUND';
  btns[0].click();
  return btns[0].textContent.trim().replace(/\\s+/g, ' ');
})()`);
console.log("clicked:", clicked);
await sleep(1200);
c.close();