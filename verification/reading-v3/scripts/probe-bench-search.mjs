import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","bench-probe"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/daynight-v1/data/bench-200.pdf")],tag:"benchprobe"});
await q.metrics(1320,860,1);
await q.waitFor(`!!document.querySelector('.reader.is-active .pdf-sheet img')`,{timeout:20000}); await sleep(500);
await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const items=[...r.querySelectorAll('.side-page, .side-item')]; items[99]?.click(); return !!items[99]; })()`);
await sleep(1000);
console.log("crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200);
const t0=Date.now(); await q.typeText('Page 100');
for(let i=0;i<14;i++){ await sleep(250); const s=await q.evalJS(`JSON.stringify({cnt:document.querySelector('[data-testid="find-count"]')?.textContent, hits:document.querySelectorAll('.pdf-text-hit-active').length, hitall:document.querySelectorAll('.pdf-text-hit').length, t:document.querySelector('.reader.is-active .pdf-text-layer')?.childElementCount||0})`); console.log(Date.now()-t0, s); }
await q.screenshot(path.join(outDir,"bench-search.png"));
// clear query and type nonexistent
await q.evalJS(`(() => { const inp=document.querySelector('[data-testid="find-input"]'); if(!inp) return false; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(inp,''); inp.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
await sleep(200);
await q.close();
