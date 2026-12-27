import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","docx-geom2"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/pages.docx")],tag:"docxgeom2"});
await q.metrics(1320,860,1); await sleep(3000);
for (const st of [0, 1600, 3200, 4800]) {
  const r=await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const sc=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); sc.scrollTop=${st}; const rects=[...host.querySelectorAll('div')].filter(d=>d.querySelector('canvas')).map(d=>({top:Math.round(d.getBoundingClientRect().top),h:Math.round(d.getBoundingClientRect().height)})).slice(0,4); return JSON.stringify({set:${st},st:sc.scrollTop,rects}); })()`);
  await sleep(700);
  console.log(r, "crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
}
await q.close();
