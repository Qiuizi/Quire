import { connect } from "./cdp.mjs";
const c = await connect(9333);
const r = await c.evaluate(`({
  title: document.querySelector('.recovery-title')?.textContent,
  reason: document.querySelector('.recovery-reason')?.textContent,
  extra: document.querySelector('.recovery-extra')?.textContent || null,
  others: [...document.querySelectorAll('.recovery-others li')].map(x => x.innerText),
  tabs: [...document.querySelectorAll('.tb-tab-name')].map(x => x.textContent),
  recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map(x => x.name)
})`);
console.log(JSON.stringify(r, null, 1));
c.close();