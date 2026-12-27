import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samples=path.resolve("verification/reading-v3/samples");
const prof=path.join(outDir,"profiles","pdf-ime"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.join(samples,"mixed.pdf")],tag:"pdfime"});
await q.metrics(1320,860,1); await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length>100`,{timeout:20000}); await sleep(300);
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200);
await q.evalJS(`(() => { const i=document.querySelector('[data-testid="find-input"]'); window.__ev=[]; for(const t of ['compositionstart','compositionupdate','compositionend','input','keydown']) i.addEventListener(t,e=>window.__ev.push(t+':'+(e.data||e.key||''))); return true; })()`);
await q.send('Input.imeSetComposition',{text:'Q',selectionStart:1,selectionEnd:1});
await sleep(200);
await q.send('Input.imeSetComposition',{text:'Quire',selectionStart:5,selectionEnd:5});
await sleep(400);
console.log("during composition", await q.evalJS(`JSON.stringify({val:document.querySelector('[data-testid="find-input"]')?.value, cnt:document.querySelector('[data-testid="find-count"]')?.textContent, hits:document.querySelectorAll('.pdf-text-hit').length, active:document.activeElement?.dataset?.testid})`));
// press Enter/Escape during composition
await q.key('Enter',{code:'Enter',windowsVirtualKeyCode:13}); await sleep(200);
console.log("after Enter during comp", await q.evalJS(`JSON.stringify({open:!!document.querySelector('[data-testid="find-input"]'), cnt:document.querySelector('[data-testid="find-count"]')?.textContent, ev:window.__ev})`));
await q.key('Escape',{code:'Escape',windowsVirtualKeyCode:27}); await sleep(200);
console.log("after Esc during comp", await q.evalJS(`JSON.stringify({open:!!document.querySelector('[data-testid="find-input"]'), cnt:document.querySelector('[data-testid="find-count"]')?.textContent, ev:window.__ev})`));
// commit composition
await q.send('Input.insertText',{text:'Quire'}); await sleep(800);
console.log("after commit", await q.evalJS(`JSON.stringify({val:document.querySelector('[data-testid="find-input"]')?.value, cnt:document.querySelector('[data-testid="find-count"]')?.textContent, active:document.querySelectorAll('.pdf-text-hit-active').length, ev:window.__ev})`));
await q.close();
