import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pptx-probe1"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/slides.pptx")],tag:"pptx1"});
await q.metrics(1320,860,1); await sleep(2800);
console.log("crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("progress", await q.evalJS(`localStorage.getItem('quire.progress.v1')`));
await q.screenshot(path.join(outDir,"pptx-initial.png"));
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:700,y:500});
for(let i=0;i<30;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:700,y:500,deltaX:0,deltaY:220}); await sleep(50); }
await sleep(800);
console.log("after wheel", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"pptx-scrolled.png"));
await q.close();
