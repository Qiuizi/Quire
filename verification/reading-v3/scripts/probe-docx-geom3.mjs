import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","docx-geom3"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/pages.docx")],tag:"docxgeom3"});
await q.metrics(1320,860,1); await sleep(3000);
for (const [idx,st] of [[1,1600],[2,3200],[3,4800]]) {
  await q.evalJS(`(() => { const host=document.querySelector('.reader.is-active .office-host'); const sc=[...host.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50); sc.scrollTop=${st}; return sc.scrollTop; })()`);
  await sleep(1200);
  console.log("st",st,"crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`), "rects", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.reader.is-active .office-host div')].filter(d=>d.querySelector('canvas')).map(d=>({top:Math.round(d.getBoundingClientRect().top),h:Math.round(d.getBoundingClientRect().height)})).slice(-3))`));
  await q.screenshot(path.join(outDir,`docx-geom3-${idx}.png`));
}
await q.close();
