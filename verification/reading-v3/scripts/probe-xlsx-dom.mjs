import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","xlsx-probe-dom"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/budget.xlsx")],tag:"xlsxdom"});
await q.metrics(1320,860,1); await sleep(2000);
console.log(await q.evalJS(`(() => { const root=document.querySelector('.reader.is-active'); return JSON.stringify([...root.querySelectorAll('*')].filter(e=>e.children.length===0).slice(0,60).map(e=>({tag:e.tagName,cls:e.className,id:e.id,text:(e.textContent||'').trim().slice(0,30)}))); })()`));
console.log(await q.evalJS(`(() => { const root=document.querySelector('.reader.is-active'); return JSON.stringify([...root.children].map(e=>({tag:e.tagName,cls:e.className,html:e.outerHTML.slice(0,200)}))); })()`));
await q.close();
