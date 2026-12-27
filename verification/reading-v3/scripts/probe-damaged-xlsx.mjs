import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","damaged-xlsx2"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/damaged.xlsx")],tag:"dmgx2"});
await q.metrics(1320,860,1); await sleep(2500);
const loc=await q.evalJS(`(() => { const b=[...document.querySelectorAll('.reader.is-active button')].find(x=>x.textContent.trim()==='预算'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
if(loc){ await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x:loc.x,y:loc.y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:loc.x,y:loc.y,button:'left',clickCount:1}); }
await sleep(2000);
console.log("notice", await q.evalJS(`document.querySelector('[data-testid="office-partial-notice"]')?.textContent || ''`));
console.log("crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent || ''`));
await q.screenshot(path.join(outDir,"damaged-xlsx-sheet2.png"));
await q.close();
