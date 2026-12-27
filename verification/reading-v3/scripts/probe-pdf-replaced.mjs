import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const work=path.join(outDir,"work4"); fs.rmSync(work,{recursive:true,force:true}); ensureDirs(work);
const file=path.join(work,"bench.pdf"); fs.copyFileSync(path.resolve("verification/daynight-v1/data/bench-200.pdf"),file);
const prof=path.join(outDir,"profiles","pdf-replaced"); fs.rmSync(prof,{recursive:true,force:true});
let q=await launchQuire({exe,outDir,profile:prof,files:[file],tag:"pdfrep1"}); await q.metrics(1320,860,1); await sleep(2000);
await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const items=[...r.querySelectorAll('.side-page, .side-item')]; items[99]?.click(); return !!items[99]; })()`); await sleep(1200);
console.log("before crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("progress", await q.evalJS(`localStorage.getItem('quire.progress.v1')`));
await q.click('[data-testid="bookmark-toggle"]'); await sleep(600); await q.close();
// replace with mixed.pdf (different content & page count)
fs.copyFileSync(path.resolve("verification/reading-v3/samples/mixed.pdf"), file);
q=await launchQuire({exe,outDir,profile:prof,files:[file],tag:"pdfrep2"}); await q.metrics(1320,860,1); await sleep(2200);
console.log("after crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("notice", await q.evalJS(`document.querySelector('[data-testid="position-notice"]')?.textContent || ''`));
await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
console.log("sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.screenshot(path.join(outDir,"pdf-replaced.png")); await q.close();
