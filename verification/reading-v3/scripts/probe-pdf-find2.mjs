import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pdf-find2"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdffind2"});
await q.metrics(1320,860,1); await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length>100`,{timeout:20000}); await sleep(300);
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200);
await q.typeText('Quire'); await sleep(700);
const state=()=>q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const act=[...r.querySelectorAll('.pdf-text-hit-active')]; const all=[...r.querySelectorAll('.pdf-text-hit')]; const rects=act.map(a=>{const b=a.getBoundingClientRect(); return {x:b.x,y:b.y,w:b.width,h:b.height,t:a.textContent}}); const img=r.querySelector('.pdf-sheet img')?.getBoundingClientRect(); return JSON.stringify({cnt:r.querySelector('[data-testid="find-count"]')?.textContent, act: act.length, all: all.length, rects, img: img&&{x:img.x,y:img.y,w:img.width,h:img.height}}); })()`);
console.log("initial", await state());
for (const key of ['Enter','Enter','Enter']) { await q.key(key,{code:key,windowsVirtualKeyCode:13}); await sleep(350); console.log(key, await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`)); }
await q.key('Enter',{code:'Enter',windowsVirtualKeyCode:13,modifiers:1,shift:true});
// try shift+enter with CDP modifier 8? harness key mods maybe ctrl only; dispatch raw keyDown with modifiers 8
await q.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:8});
await q.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:8});
await sleep(350); console.log("shiftEnter", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
// zoom in 2x
await q.key('=',{code:'Equal',windowsVirtualKeyCode:187,ctrl:true}); await sleep(500); await q.key('=',{code:'Equal',windowsVirtualKeyCode:187,ctrl:true}); await sleep(900);
console.log("zoomed", await state());
await q.screenshot(path.join(outDir,"mixed-find-zoomed.png"));
// Escape focus
await q.key('Escape',{code:'Escape',windowsVirtualKeyCode:27}); await sleep(250);
console.log("after esc", await q.evalJS(`JSON.stringify({findbar:!!document.querySelector('[data-testid="find-input"]'), active:document.activeElement?.className, testid:document.activeElement?.dataset?.testid, hits:document.querySelectorAll('.pdf-text-hit-active').length})`));
await q.close();
