import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { fileURLToPath } from "node:url";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
const prof=path.join(outDir,"profiles","pdf-probe"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdfprobe"});
await q.metrics(1320,860,1);
await q.waitFor(`!!document.querySelector('.reader.is-active .pdf-sheet img')`,{timeout:20000});
await sleep(1200);
console.log("items", await q.evalJS(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length`));
console.log("texts", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.reader.is-active .pdf-text-layer span')].map(s=>s.textContent).join('').slice(0,200))`));
console.log("errs", await q.evalJS(`document.querySelector('.reader.is-active .notice-warn')?.innerText || ''`));
await q.screenshot(path.join(outDir,"mixed-textlayer.png"));
await q.close();

