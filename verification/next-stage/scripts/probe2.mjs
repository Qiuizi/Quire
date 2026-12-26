import { connect } from "./cdp.mjs";
const c = await connect(9333);
const info = await c.evaluate(`JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight, contentW: document.querySelector('.content')?.clientWidth, contentH: document.querySelector('.content')?.clientHeight, contentTop: document.querySelector('.content')?.scrollTop, pages: [...document.querySelectorAll('.pdf-page')].map(e=>{const r=e.getBoundingClientRect();return {p:e.dataset.page,top:Math.round(r.top),bottom:Math.round(r.bottom),w:Math.round(r.width),h:Math.round(r.height)}})})`);
console.log(info);
await c.evaluate(`document.querySelector('.side-page[aria-label="第 5 页"]').click()`);
await new Promise(r=>setTimeout(r,700));
console.log("AFTER CLICK 5", await c.evaluate(`JSON.stringify({pageInput: document.querySelector('.page-input')?.value, activeSide: document.querySelector('.side-page.active')?.textContent, scrollTop: document.querySelector('.content').scrollTop, max: document.querySelector('.content').scrollHeight - document.querySelector('.content').clientHeight})`));
await c.screenshot("D:/Qiuizi/project/Quire/verification/next-stage/logs/real-02-page5-old.png");
c.close();
