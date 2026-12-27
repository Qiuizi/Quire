import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samp=path.resolve("verification/daynight-v1/samples");
const prof=path.join(outDir,"profiles","tabs12b"); fs.rmSync(prof,{recursive:true,force:true});
const p=(n)=>path.join(samp,n);
const init=["walk.md","appendix.pdf","club.xlsx","club.pptx","club.docx","图的遍历.md"].map(p);
const t0=Date.now();
const q=await launchQuire({exe,outDir,profile:prof,files:init,tag:"tabs12b"}); await q.metrics(1320,860,1); await sleep(2500);
const files12=["network.md","utf-16.txt","walk.md","before.pdf","after.pdf","moved-doc.pdf","slides.pdf","appendix.pdf","club.xlsx","club.pptx","club.docx","图的遍历.md"].map(p);
for(const f of files12){ spawn(exe,[f],{stdio:"ignore",cwd:process.cwd(),env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}}).on("error",()=>{}); await sleep(450); }
await sleep(3500);
const t=Date.now();
try{ const res=await Promise.race([q.evalJS(`JSON.stringify({totalTabs:document.querySelectorAll('.reader.is-active .tb-tab').length, active:document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent, actives:document.querySelectorAll('.reader.is-active').length})`), new Promise((_,rej)=>setTimeout(()=>rej(new Error('race timeout 30s')),30000))]); console.log("elapsed",Date.now()-t0,"evalms",Date.now()-t,"res",res); }catch(e){ console.log("ERR",String(e)); }
await q.close();
