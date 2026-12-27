import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe6"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx6"});
await q.metrics(1320,860,1); await sleep(1600);
async function clickAt(x,y){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(300); }
console.log("A1 crumb", await (async()=>{await clickAt(82,141); return q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`);})());
const loc = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
await clickAt(loc.x,loc.y); await sleep(400);
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:400});
for(let i=0;i<4;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:400,deltaX:0,deltaY:220}); await sleep(150); }
await sleep(400); await q.screenshot(path.join(outDir,"budget-wheel4.png"));
await q.close();
