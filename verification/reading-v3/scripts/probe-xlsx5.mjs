import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe5"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsx5"});
await q.metrics(1320,860,1); await sleep(1600);
async function clickAt(x,y){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(300); }
console.log("initial", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await clickAt(82,141); console.log("after A1", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await clickAt(171,141); console.log("after B1", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.close();
