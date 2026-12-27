import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pptx-probe3"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/slides.pptx")],tag:"pptx3"});
await q.metrics(1320,860,1); await sleep(2600);
async function scrollToSlide(n){
  for(let k=0;k<10;k++){
    const cur=await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent || ''`);
    const m=cur.match(/第\s*(\d+)\s*页/); const c=m?parseInt(m[1],10):1; if(c===n) return cur;
    const step=(n-c)*960; await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const s=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); if(!s) return 0; s.scrollTop += ${step}; return s.scrollTop; })()`); await sleep(500);
  }
  return await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`);
}
console.log("goto", await scrollToSlide(19)); await sleep(400);
await q.screenshot(path.join(outDir,"pptx-slide19.png"));
await q.click('[data-testid="bookmark-toggle"]'); await sleep(700);
console.log("bm", await q.evalJS(`localStorage.getItem('quire.bookmarks.v1')`));
// scroll away to slide 2 then click bookmark
await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const s=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); if(s) s.scrollTop=0; })()`); await sleep(700);
console.log("away", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
await q.click('[data-testid="bookmark-item"] .bm-main'); await sleep(800);
console.log("jump back", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.close();
q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/slides.pptx")],tag:"pptx3r"});
await q.metrics(1320,860,1); await sleep(3000);
console.log("restart", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"pptx-restart19.png"));
await q.close();
