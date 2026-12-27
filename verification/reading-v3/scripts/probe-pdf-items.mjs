import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pdf-probe-items"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdfitems"});
await q.metrics(1320,860,1); await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length>100`,{timeout:20000}); await sleep(300);
console.log(await q.evalJS(`JSON.stringify([...document.querySelectorAll('.reader.is-active .pdf-text-layer span')].slice(0,50).map(s=>({t:s.textContent,left:s.style.left,top:s.style.top,w:s.style.width,h:s.style.height,i:s.dataset.pdfItem})))`));
await q.close();

