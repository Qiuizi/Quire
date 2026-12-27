import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const outDir=path.resolve("verification/reading-v3/evidence/probe");
async function run(exe,tag){
  const prof=path.join(outDir,"profiles","pdflast-"+tag); fs.rmSync(prof,{recursive:true,force:true});
  const q=await launchQuire({exe:path.resolve(exe),outDir,profile:prof,files:[path.resolve("verification/daynight-v1/samples/appendix.pdf")],tag:"pdflast-"+tag});
  await sleep(1800);
  await q.evalJS(`(() => { const el=document.querySelector('.reader.is-active .page-input'); el.focus(); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(el,'5'); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true})); return true; })()`);
  await sleep(1500);
  const r=await q.evalJS(`JSON.stringify((()=>{ const r=document.querySelector('.reader.is-active'); const c=r.querySelector('.reader-main.content'); const cr=c.getBoundingClientRect(); const sh=[...r.querySelectorAll('.pdf-sheet')].map((s,i)=>{const b=s.getBoundingClientRect(); const img=s.querySelector('img'); return {page:i+1,top:Math.round(b.top),bottom:Math.round(b.bottom),h:Math.round(b.height),w:Math.round(b.width),vis:Math.round(Math.max(0,Math.min(b.bottom,cr.bottom)-Math.max(b.top,cr.top))/b.height*100),img:!!(img&&img.complete&&img.naturalWidth>0)};}); return {vp:[innerWidth,innerHeight],content:{top:Math.round(cr.top),bottom:Math.round(cr.bottom),h:Math.round(cr.height)},scrollTop:Math.round(c.scrollTop),scrollMax:Math.round(c.scrollHeight-c.clientHeight),sheets:sh,zoom:r.querySelector('.zoom-readout')?.textContent,crumb:r.querySelector('.doc-crumb')?.textContent}; })())`);
  console.log(tag, r);
  await q.close();
}
await run("builds/0.2.0-daynight-local2/quire.exe","old");
await run("builds/0.2.0-reading-v3/quire.exe","new");
