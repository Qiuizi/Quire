import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
async function open(files, tag){ const prof=path.join(outDir,"profiles",tag); fs.rmSync(prof,{recursive:true,force:true}); const q=await launchQuire({exe,outDir,profile:prof,files,tag}); await q.metrics(1320,860,1); await sleep(1600); return q; }
const samples=path.resolve("verification/reading-v3/samples");
// 1 no results
let q=await open([path.join(samples,"mixed.pdf")],"st-noresults");
await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length>100`,{timeout:20000});
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(150); await q.typeText('NoSuchTermXYZ'); await sleep(800);
console.log("[no-results]", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
await q.close();
// 2 scanned no text
q=await open([path.join(samples,"scanned.pdf")],"st-notext");
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(150); await q.typeText('hello'); await sleep(1400);
console.log("[no-text]", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`), "spans", await q.evalJS(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length`));
await q.screenshot(path.join(outDir,"scanned-page.png"));
await q.close();
// 3 bench jump to 150
q=await open([path.resolve("verification/daynight-v1/data/bench-200.pdf")],"st-bench150");
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(150); await q.typeText('Page 150');
await sleep(120); console.log("[loading]", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
for(let i=0;i<30;i++){ await sleep(200); const cnt=await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent||''`); if(cnt && !cnt.includes('检索中')){ console.log("[ready after]", (i+1)*200+120, cnt); break; } }
console.log("[bench150] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await sleep(900);
console.log("[bench150] hits", await q.evalJS(`JSON.stringify({active:document.querySelectorAll('.pdf-text-hit-active').length, all:document.querySelectorAll('.pdf-text-hit').length, activeText:[...document.querySelectorAll('.pdf-text-hit-active')].map(e=>e.textContent).join(''), layerPage:document.querySelector('.reader.is-active .pdf-text-layer')?.dataset.pdfLayerPage})`));
await q.screenshot(path.join(outDir,"bench-150-hit.png"));
await q.close();
