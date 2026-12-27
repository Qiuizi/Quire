import { launchQuire, sleep, ensureDirs, pwsh } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
const getClip = () => pwsh(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw`);
async function open(name, tag){
  const prof=path.join(outDir,"profiles",tag); fs.rmSync(prof,{recursive:true,force:true});
  const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/"+name)],tag});
  await q.metrics(1320,860,1); await sleep(2200); return q;
}
// two-column
let q=await open("two-column.pdf","pdf-two");
console.log("two spans", await q.evalJS(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length`));
const selAll = await q.evalJS(`(() => { const ss=[...document.querySelectorAll('.reader.is-active .pdf-text-layer span')]; if(!ss.length) return 0; const r=document.createRange(); r.setStartBefore(ss[0]); r.setEndAfter(ss[ss.length-1]); const s=getSelection(); s.removeAllRanges(); s.addRange(r); return ss.length; })()`);
await q.key('c',{code:'KeyC',windowsVirtualKeyCode:67,ctrl:true}); await sleep(500);
const clip = getClip();
console.log("two clip len", clip.length, "head", JSON.stringify(clip.slice(0,120)), "tail", JSON.stringify(clip.slice(-120)));
console.log("ALPHA01<ALPHA20<BETA01", clip.indexOf('ALPHA-01'), clip.indexOf('ALPHA-20'), clip.indexOf('BETA-01'));
await q.screenshot(path.join(outDir,"two-column-text.png"));
await q.close();
// rotated
q=await open("rotated.pdf","pdf-rot");
console.log("rot spans", await q.evalJS(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length`));
console.log("rot box", await q.evalJS(`(() => { const img=document.querySelector('.reader.is-active .pdf-sheet img'); const s=document.querySelector('.reader.is-active .pdf-text-layer span'); const ib=img?.getBoundingClientRect(), sb=s?.getBoundingClientRect(); return JSON.stringify({img:ib&&{x:ib.x,y:ib.y,w:ib.width,h:ib.height}, span:sb&&{x:sb.x,y:sb.y,w:sb.width,h:sb.height}, text:document.querySelector('.reader.is-active .pdf-text-layer')?.textContent.slice(0,80)}); })()`));
await q.screenshot(path.join(outDir,"rotated-text.png"));
await q.close();
// scanned
q=await open("scanned.pdf","pdf-scan");
await q.key('f',{code:'KeyF',windowsVirtualKeyCode:70,ctrl:true}); await sleep(200); await q.typeText('hello'); await sleep(1500);
console.log("scan count", await q.evalJS(`document.querySelector('[data-testid="find-count"]')?.textContent`));
await q.close();
