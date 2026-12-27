import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); ensureDirs(outDir);
const samples=path.resolve("verification/reading-v3/samples");
const work=path.join(outDir,"work2"); fs.rmSync(work,{recursive:true,force:true}); ensureDirs(work);
const keyOf=(p)=>p.replace(/\\/g,"\\").toLowerCase();
const fnv=(file)=>{const b=fs.readFileSync(file); let h=14695981039346656037n; for(const x of b){h^=BigInt(x); h=(h*1099511628211n)&0xffffffffffffffffn;} return h.toString(16).padStart(16,"0");};
async function launched(tag, seed, file){
  const prof=path.join(outDir,"profiles",tag); fs.rmSync(prof,{recursive:true,force:true});
  let q=await launchQuire({exe,outDir,profile:prof,files:[],tag:tag+"-seed"});
  await q.waitFor(`!!document.querySelector('.home')`,{timeout:20000});
  await q.evalJS(`localStorage.setItem('quire.progress.v1', ${JSON.stringify(JSON.stringify(seed.progress))}); localStorage.setItem('quire.bookmarks.v1', ${JSON.stringify(JSON.stringify(seed.bookmarks))});`);
  await q.close();
  q=await launchQuire({exe,outDir,profile:prof,files:[file],tag:tag+"-run"});
  await q.metrics(1320,860,1); await sleep(3000);
  return {q,prof};
}
// 1 reorder
{
  const f=path.join(work,"reorder.xlsx"); fs.copyFileSync(path.join(samples,"budget-reordered.xlsx"),f); const fp=fnv(f);
  const {q}=await launched("reorder",{progress:{[keyOf(f)]:{sheet:"预算",cell:"B42",fingerprint:fp,at:Date.now()}},bookmarks:{[keyOf(f)]:[{id:"b1",title:"预算 · B42",kind:"xlsx",anchor:{sheet:"预算",cell:"B42",fingerprint:fp},at:Date.now()}]}},f);
  console.log("[reorder] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
  console.log("[reorder] notice", await q.evalJS(`document.querySelector('[data-testid="position-notice"]')?.textContent || ''`));
  await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
  console.log("[reorder] sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
  await q.screenshot(path.join(outDir,"sem-reorder.png")); await q.close();
}
// 2 deleted
{
  const f=path.join(work,"deleted.xlsx"); fs.copyFileSync(path.join(samples,"budget-deleted.xlsx"),f); const fp=fnv(f);
  const {q}=await launched("deleted",{progress:{[keyOf(f)]:{sheet:"预算",cell:"B42",fingerprint:fp,at:Date.now()}},bookmarks:{[keyOf(f)]:[{id:"b1",title:"预算 · B42",kind:"xlsx",anchor:{sheet:"预算",cell:"B42",fingerprint:fp},at:Date.now()}]}},f);
  console.log("[deleted] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
  console.log("[deleted] notice", await q.evalJS(`document.querySelector('[data-testid="position-notice"]')?.textContent || ''`));
  await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
  console.log("[deleted] sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
  await q.screenshot(path.join(outDir,"sem-deleted.png")); await q.close();
}
// 3 hidden pptx
{
  const f=path.join(work,"hidden.pptx"); fs.copyFileSync(path.join(samples,"slides-hidden.pptx"),f); const fp=fnv(f);
  const {q}=await launched("hidden",{progress:{[keyOf(f)]:{slide:7,fingerprint:fp,at:Date.now()}},bookmarks:{[keyOf(f)]:[{id:"b1",title:"第 8 页幻灯片",kind:"pptx",anchor:{slide:7,fingerprint:fp},at:Date.now()}]}},f);
  console.log("[hidden] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
  console.log("[hidden] notice", await q.evalJS(`document.querySelector('[data-testid="position-notice"]')?.textContent || ''`));
  await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
  console.log("[hidden] sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
  await q.screenshot(path.join(outDir,"sem-hidden.png")); await q.close();
}
// 4 docx replaced (fingerprint of original, file is alt)
{
  const orig=path.join(samples,"pages.docx"), alt=path.join(samples,"pages-alt.docx"); const fp=fnv(orig); const f=path.join(work,"pages-replaced.docx"); fs.copyFileSync(alt,f);
  const {q}=await launched("docx-replaced",{progress:{[keyOf(f)]:{page:1,fingerprint:fp,at:Date.now()}},bookmarks:{[keyOf(f)]:[{id:"b1",title:"第 2 页",kind:"docx",anchor:{page:1,fingerprint:fp},at:Date.now()}]}},f);
  console.log("[docx-replaced] crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
  console.log("[docx-replaced] notice", await q.evalJS(`document.querySelector('[data-testid="position-notice"]')?.textContent || ''`));
  await q.click('[data-testid="sidebar-toggle"]'); await sleep(200); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(300);
  console.log("[docx-replaced] sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
  await q.screenshot(path.join(outDir,"sem-docx-replaced.png")); await q.close();
}
