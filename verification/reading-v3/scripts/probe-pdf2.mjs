import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
const prof=path.join(outDir,"profiles","pdf-probe2"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdfprobe2"});
await q.metrics(1320,860,1);
await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length > 100`,{timeout:20000});
await sleep(400);
// programmatic select English sentence line
const sel = await q.evalJS(`(() => { const spans=[...document.querySelectorAll('.reader.is-active .pdf-text-layer span')]; const txt=spans.map(s=>s.textContent).join(''); const start=txt.indexOf('Second paragraph'); const end=txt.indexOf('中文文字。')+5; let pos=0, a=null,b=null; for(const s of spans){ const len=s.textContent.length; if(!a && start>=pos && start<pos+len) a={s,off:start-pos}; if(!b && end>pos && end<=pos+len) b={s,off:end-pos}; pos+=len; } if(!a||!b) return 'notfound '+start+' '+end; const r=document.createRange(); r.setStart(a.s.firstChild,a.off); r.setEnd(b.s.firstChild,b.off); const sl=getSelection(); sl.removeAllRanges(); sl.addRange(r); return txt.slice(start,end); })()`);
console.log("selected logical:", sel);
await q.evalJS(`document.execCommand('copy')`);
await sleep(150);
const clip = await q.evalJS(`navigator.clipboard.readText().catch(e=>'ERR '+e.message)`);
console.log("clipboard:", JSON.stringify(clip));
// Ctrl+F search
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true});
await sleep(250);
console.log("focused", await q.evalJS(`document.activeElement?.className + '/' + document.activeElement?.dataset?.testid`));
await q.typeText('Conditional Probability');
await sleep(1200);
console.log("count", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
console.log("activeHits", await q.evalJS(`document.querySelectorAll('.pdf-text-hit-active').length`));
console.log("activeText", await q.evalJS(`[...document.querySelectorAll('.pdf-text-hit-active')].map(x=>x.textContent).join('')`));
await q.screenshot(path.join(outDir,"mixed-find.png"));
await q.key('Escape',{code:'Escape',windowsVirtualKeyCode:27});
await sleep(150);
console.log("afterEsc", await q.evalJS(`JSON.stringify({open:!!document.querySelector('.find-bar'), active:document.activeElement?.className, testid:document.activeElement?.dataset?.testid, hits:document.querySelectorAll('.pdf-text-hit-active').length})`));
await q.close();
