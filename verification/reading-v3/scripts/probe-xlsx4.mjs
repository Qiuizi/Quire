import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe4"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx4"});
await q.metrics(1320,860,1); await sleep(1600);
async function clickAt(x,y){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(250); }
const loc = await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
await clickAt(loc.x,loc.y); await sleep(500);
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:500});
for(let i=0;i<10;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:500,deltaX:0,deltaY:220}); await sleep(60); }
await sleep(500); await q.screenshot(path.join(outDir,"budget-scroll10.png"));
// guess B42 row
const coord = await q.evalJS(`(() => { const c=[...document.querySelectorAll('.reader.is-active canvas')].pop(); const r=c.getBoundingClientRect(); return {l:r.left,t:r.top,w:r.width,h:r.height}; })()`);
console.log("canvas", coord);
await clickAt(171, 185);
console.log("crumb1", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"budget-click.png"));
await q.close();
