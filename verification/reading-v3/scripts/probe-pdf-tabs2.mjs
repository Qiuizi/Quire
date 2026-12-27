import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samples=path.resolve("verification/reading-v3/samples"); const bench=path.resolve("verification/daynight-v1/data/bench-200.pdf");
const prof=path.join(outDir,"profiles","st-tabs2"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[bench,path.join(samples,"mixed.pdf")],tag:"sttabs2"}); await q.metrics(1320,860,1); await sleep(2000);
async function clickAt(x,y){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(250); }
await clickAt(55,24);
await q.waitFor(`!!document.querySelector('.reader.is-active .pdf-sheet img') && (document.querySelector('.reader.is-active .crumb-second')?.textContent||'').includes('200')`,{timeout:15000});
console.log("[tabs] bench ready", await q.evalJS(`JSON.stringify({crumb:document.querySelector('.reader.is-active .crumb-second')?.textContent, tab:document.querySelector('.tb-tab.active')?.innerText})`));
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200); await q.typeText('Page 199'); await sleep(150);
console.log("mid cnt", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
await clickAt(200,24); await sleep(2600);
console.log("[tabs] mixed after", await q.evalJS(`JSON.stringify({crumb:document.querySelector('.reader.is-active .crumb-second')?.textContent, bar:!!document.querySelector('.reader.is-active [data-testid="find-input"]'), hits:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit').length, activeReaderPage:document.querySelector('.reader.is-active .pdf-text-layer')?.dataset.pdfLayerPage})`));
await clickAt(55,24); await sleep(2600);
console.log("[tabs] back bench", await q.evalJS(`JSON.stringify({crumb:document.querySelector('.reader.is-active .crumb-second')?.textContent, bar:!!document.querySelector('.reader.is-active [data-testid="find-input"]'), hits:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit').length, act:document.querySelector('.reader.is-active')?.querySelectorAll('.pdf-text-hit-active').length})`));
await q.screenshot(path.join(outDir,"st-tabs2-back.png"));
await q.close();
