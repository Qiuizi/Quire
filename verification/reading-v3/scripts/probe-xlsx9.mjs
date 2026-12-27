import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe9"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx9"});
await q.metrics(1320,860,1); await sleep(1700);
async function clickAt(x,y,ms=250){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(ms); }
const tab = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
await clickAt(tab.x,tab.y); await sleep(300);
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:400});
for(let i=0;i<2;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:400,deltaX:0,deltaY:220}); await sleep(150); }
await sleep(300);
// dynamic reference
await clickAt(171, 160); let crumb=await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`); console.log("ref", crumb);
let refRow=parseInt((crumb||'').match(/B(\d+)/)?.[1]||'0',10); let y=160+(42-refRow)*21.7; let got='';
for (let k=0;k<5;k++){ await clickAt(171, y, 250); got=await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`); console.log("try", y.toFixed(1), got); if (got==='预算 · B42') break; const m=(got||'').match(/B(\d+)/); if(!m) break; y += (42-parseInt(m[1],10))*21.7; }
await sleep(300); await q.screenshot(path.join(outDir,"xlsx-b42-center.png"));
await q.click('[data-testid="bookmark-toggle"]'); await sleep(300);
await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
console.log("sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.screenshot(path.join(outDir,"xlsx-bookmarks.png"));
await q.click('[data-testid="bookmark-item"] .bm-main'); await sleep(500);
console.log("after jump", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.close();
q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx9r"});
await q.metrics(1320,860,1); await sleep(2600);
console.log("restart", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("progress", await q.evalJS(`localStorage.getItem('quire.progress.v1')`));
await q.screenshot(path.join(outDir,"xlsx-b42-restart.png"));
await q.close();
