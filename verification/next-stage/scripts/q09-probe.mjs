import { connect } from "./cdp.mjs";
const c = await connect(9334);
console.log(JSON.stringify(await c.evaluate(`({tabs:[...document.querySelectorAll('.tb-tab')].map(t=>({n:t.querySelector('.tb-tab-name')?.textContent, active:t.classList.contains('active')})), doc:document.querySelector('.doc-name')?.textContent||null, reader:!!document.querySelector('.reader'), text:document.querySelector('.plain-text')?.textContent?.slice(0,30)||null, loaded:[...document.querySelectorAll('.pdf-page img')].filter(i=>i.complete&&i.naturalWidth>0).length})`)));
c.close();
