import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
for (const name of ["damaged.docx","damaged.pptx","damaged.xlsx"]) {
  const prof=path.join(outDir,"profiles","damaged-"+name); fs.rmSync(prof,{recursive:true,force:true});
  const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/"+name)],tag:"dmg-"+name});
  await q.metrics(1320,860,1); await sleep(3000);
  console.log("["+name+"] notice", await q.evalJS(`document.querySelector('[data-testid="office-partial-notice"]')?.textContent || ''`));
  console.log("["+name+"] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent || ''`));
  console.log("["+name+"] failCard", await q.evalJS(`document.querySelector('.failure-card, .recovery-card, [class*=fail]')?.innerText.slice(0,200) || ''`));
  await q.screenshot(path.join(outDir,"damaged-"+name.replace('.','-')+".png"));
  await q.close();
}
