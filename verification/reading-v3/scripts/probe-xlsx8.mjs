import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe8"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx8"});
await q.metrics(1320,860,1); await sleep(1600);
async function clickAt(x,y,ms=250){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(ms); }
const tab = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
await clickAt(tab.x,tab.y); await sleep(300);
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:400});
for(let i=0;i<2;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:400,deltaX:0,deltaY:220}); await sleep(150); }
await sleep(300);
await clickAt(171,547, 400);
console.log("crumb after click", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"budget-b42.png"));
await q.click('[data-testid="bookmark-toggle"]'); await sleep(300);
console.log("toast", await q.evalJS(`document.querySelector('.toast')?.textContent`));
console.log("bookmarkStore", await q.evalJS(`localStorage.getItem('quire.bookmarks.v1')`));
// open sidebar bookmarks
await q.click('[data-testid="sidebar-toggle"]'); await sleep(200);
const btab = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.side-tab')].find(x=>x.textContent.includes('书签')); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
console.log("btab", btab);
if(btab) await clickAt(btab.x, btab.y);
await sleep(400); await q.screenshot(path.join(outDir,"budget-bookmarks.png"));
console.log("bm html", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.close();
// restart with same profile
q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx8r"});
await q.metrics(1320,860,1); await sleep(2600);
console.log("restart crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("progress", await q.evalJS(`localStorage.getItem('quire.progress.v1')`));
await q.screenshot(path.join(outDir,"budget-b42-restart.png"));
await q.close();
