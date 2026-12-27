import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
const samples=path.resolve("verification/reading-v3/samples");
const prof=path.join(outDir,"profiles","docx-probe3"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[path.join(samples,"pages.docx")],tag:"docx3"});
await q.metrics(1320,860,1); await sleep(2800);
async function scrollPages(n){
  for(let k=0;k<12;k++){
    const cur=await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent || ''`);
    const m=cur.match(/第\s*(\d+)\s*页/); const c=m?parseInt(m[1],10):1; if(c===n) return cur;
    await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const s=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); if(!s) return 0; s.scrollTop += ${(n-c)*1550}; return s.scrollTop; })()`); await sleep(600);
  }
  return await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`);
}
console.log("goto3", await scrollPages(3)); await sleep(300);
await q.screenshot(path.join(outDir,"docx-page3.png"));
await q.click('[data-testid="bookmark-toggle"]'); await sleep(700);
console.log("bm", await q.evalJS(`localStorage.getItem('quire.bookmarks.v1')`));
await scrollPages(6); await sleep(400); console.log("away", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
console.log("sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.click('[data-testid="bookmark-item"] .bm-main'); await sleep(800);
console.log("jump back", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.waitFor(`(() => { const imgs=document;; return true; })()`,{timeout:1000}).catch(()=>{});
await q.screenshot(path.join(outDir,"docx-jumpback3.png"));
await sleep(700); await q.close();
q=await launchQuire({exe,outDir,profile:prof,files:[path.join(samples,"pages.docx")],tag:"docx3r"});
await q.metrics(1320,860,1); await sleep(3000);
console.log("restart", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("progress", await q.evalJS(`localStorage.getItem('quire.progress.v1')`));
await q.screenshot(path.join(outDir,"docx-restart3.png"));
await q.close();
