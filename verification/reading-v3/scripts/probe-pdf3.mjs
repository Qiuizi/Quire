import { launchQuire, sleep, ensureDirs, pwsh } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pdf-probe2b"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdfprobe2b"});
await q.metrics(1320,860,1);
await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length > 100`,{timeout:20000});
await sleep(400);
// find spans for lines containing Second paragraph/together with
const box = await q.evalJS(`(() => { const ss=[...document.querySelectorAll('.reader.is-active .pdf-text-layer span')]; const texts=ss.map(s=>s.textContent); const full=texts.join(''); const start=full.indexOf('Second paragraph'); const end=full.indexOf('中文文字。')+5; let pos=0,a,b; for(const s of ss){const len=s.textContent.length; if(a==null && start>=pos && start<pos+len){const r=s.getBoundingClientRect(); a={x:r.left+1,y:r.top+r.height*0.65};} if(b==null && end>pos && end<=pos+len){const r=s.getBoundingClientRect(); b={x:r.right-1,y:r.top+r.height*0.65};} pos+=len;} const aEl=ss[0]; return {start,end,a,b}; })()`);
console.log("box", box);
console.log("spans", await q.evalJS(`(() => { const ss=[...document.querySelectorAll('.reader.is-active .pdf-text-layer span')]; let pos=0; return JSON.stringify(ss.map((s,i)=>i+':'+s.textContent).slice(0,80)); })()`));
await q.close();
