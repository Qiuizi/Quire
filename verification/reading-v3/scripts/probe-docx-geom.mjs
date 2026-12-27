import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","docx-geom"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/pages.docx")],tag:"docxgeom"});
await q.metrics(1320,860,1); await sleep(3000);
console.log("geom", await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const sc=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); const pages=[...host.querySelectorAll('div')].filter(d=>d.querySelector('canvas') && d.style.position==='absolute' && d.style.height && parseFloat(d.style.height)>1000).slice(0,8).map(d=>({top:d.style.top,h:d.style.height,canv:[...d.querySelectorAll('canvas')].length})); return JSON.stringify({sh:sc.scrollHeight,ch:sc.clientHeight,st:sc.scrollTop, pages}); })()`));
for (const idx of [1,2,3]) {
  const st = idx * 1608; // guess pitch
  await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const sc=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); sc.scrollTop=${st}; return sc.scrollTop; })()`);
  await sleep(700);
  console.log("idx",idx,"st",st,"crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
  await q.screenshot(path.join(outDir,`docx-geom-${idx}.png`));
}
await q.close();
