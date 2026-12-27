import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe3"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx3"});
await q.metrics(1320,860,1); await sleep(1800);
console.log("tabs", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.reader.is-active .xlsx-tab-nav, .reader.is-active button')].map(b=>({t:b.textContent.trim(),c:b.className})).filter(x=>['目录','预算','备注'].includes(x.t)))`));
// click 预算 button by mouse
const loc = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
for (const type of ['mousePressed','mouseReleased']) await q.send('Input.dispatchMouseEvent',{type,x:loc.x,y:loc.y,button:'left',clickCount:1});
await sleep(800);
console.log("afterTab crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
// wheel down
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:500});
for(let i=0;i<12;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:500,deltaX:0,deltaY:220}); await sleep(80); }
await sleep(500);
console.log("afterWheel crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"budget-scrolled.png"));
// click around B42 cell: need see screenshot; first dump cell geometry via canvas? just click known coords guess
await q.close();
