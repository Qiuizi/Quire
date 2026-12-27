import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const S=path.resolve("verification/daynight-v1/samples"); const F=S;
const order=["slides.pdf","club.docx","club.xlsx","gbk.txt","walk.md","club.pptx","appendix.pdf","图的遍历.md"].map(n=>path.join(F,n));
for(let round=1;round<=5;round++){
  const prof=path.join(outDir,"profiles","burst8-"+round); fs.rmSync(prof,{recursive:true,force:true});
  const t0=Date.now(); let q=null;
  try{
    q=await launchQuire({exe,outDir,profile:prof,files:[path.join(F,"walk.md")],tag:"burst8-"+round});
    await q.waitFor(`!!document.querySelector('.reader.is-active')`,{timeout:20000});
    await q.metrics(1320,860,1); await sleep(300);
    for(const f of order){ const base=path.basename(f); const ts=Date.now(); spawn(exe,[f],{stdio:"ignore",cwd:outDir,env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}}).on("error",()=>{}); try{ await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`,{timeout:20000,label:"open "+base}); console.log(`R${round} ${Date.now()-t0}ms opened ${base} in ${Date.now()-ts}ms`); }catch(e){ console.log(`R${round} FAIL ${base}: ${String(e).slice(0,160)}`); throw e; } await sleep(base.endsWith(".docx")||base.endsWith(".pptx")||base.endsWith(".xlsx")?1500:700); }
    console.log(`R${round} ALL OK in ${Date.now()-t0}ms`); await q.close(); q=null; await sleep(800);
  }catch(e){ console.log(`R${round} ERR total ${Date.now()-t0}ms`, String(e).slice(0,200)); try{ await q.close(); }catch{} await sleep(1500); }
}


