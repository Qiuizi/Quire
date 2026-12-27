import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samples=path.resolve("verification/reading-v3/samples"); const bench=path.resolve("verification/daynight-v1/data/bench-200.pdf");
async function open(files, tag){ const prof=path.join(outDir,"profiles",tag); fs.rmSync(prof,{recursive:true,force:true}); const q=await launchQuire({exe,outDir,profile:prof,files,tag}); await q.metrics(1320,860,1); await sleep(1600); return q; }
// cancel with Escape
let q=await open([bench],"st-cancel");
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(150); await q.typeText('Page 199'); await sleep(150);
console.log("[cancel] mid cnt", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
await q.key('Escape',{code:'Escape',windowsVirtualKeyCode:27}); await sleep(2600);
console.log("[cancel] after", await q.evalJS(`JSON.stringify({bar:!!document.querySelector('[data-testid="find-input"]'), hits:document.querySelectorAll('.pdf-text-hit').length, active:document.querySelectorAll('.pdf-text-hit-active').length, focus:document.activeElement?.className})`));
// query change mid-flight
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200); await q.typeText('Page 199'); await sleep(150);
await q.key('a',{code:'KeyA',windowsVirtualKeyCode:65,ctrl:true}); await q.typeText('Page 120');
let ready=''; for(let i=0;i<30;i++){ await sleep(200); ready=await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent||''`); if(ready && !ready.includes('检索中')) break; }
console.log("[stale-query] count", ready, "crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`), "activeText", await q.evalJS(`[...document.querySelectorAll('.pdf-text-hit-active')].map(e=>e.textContent).join('')`));
await q.close();
// switch tabs mid-flight
q=await open([bench, path.join(samples,"mixed.pdf")],"st-tabs");
console.log("tabs start", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.tb-tab')].map(t=>t.getAttribute('aria-selected')||t.className))`));
async function clickAt(x,y){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(250); }
await clickAt(55,24); await sleep(900); // bench tab
console.log("[tabs] active bench crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(150); await q.typeText('Page 199'); await sleep(150);
await clickAt(200,24); await sleep(2600); // mixed tab
console.log("[tabs] mixed after switch", await q.evalJS(`JSON.stringify({crumb:document.querySelector('.reader.is-active .crumb-second')?.textContent, bar:!!document.querySelector('.reader.is-active [data-testid="find-input"]'), hits:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit').length})`));
await clickAt(55,24); await sleep(1200);
console.log("[tabs] back bench", await q.evalJS(`JSON.stringify({crumb:document.querySelector('.reader.is-active .crumb-second')?.textContent, bar:!!document.querySelector('.reader.is-active [data-testid="find-input"]'), hits:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit').length, active:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit-active').length})`));
await q.screenshot(path.join(outDir,"st-tabs-back.png"));
await q.close();
