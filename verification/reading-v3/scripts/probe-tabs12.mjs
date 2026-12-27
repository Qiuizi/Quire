import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samp=path.resolve("verification/daynight-v1/samples");
const prof=path.join(outDir,"profiles","tabs12"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.join(samp,"walk.md")],tag:"tabs12"}); await q.metrics(1320,860,1); await sleep(800);
const files=["network.md","utf-16.txt","walk.md","before.pdf","after.pdf","moved-doc.pdf","slides.pdf","appendix.pdf","club.xlsx","club.pptx","club.docx","图的遍历.md"].map(n=>path.join(samp,n));
const t0=Date.now();
for(const f of files){ const t=Date.now(); spawn(exe,[f],{stdio:"ignore",cwd:process.cwd(),env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}}).on("error",()=>{}); await sleep(450); try{ const n=await q.evalJS(`document.querySelectorAll('.tb-tab').length`); console.log(Date.now()-t0, path.basename(f), "tabs", n, "ping", Date.now()-t); }catch(e){ console.log(Date.now()-t0, path.basename(f), "PING ERR", String(e).slice(0,120)); } }
await sleep(3500);
try{ console.log("final", await q.evalJS(`JSON.stringify({tabs:document.querySelectorAll('.tb-tab').length, active:document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent})`)); }catch(e){ console.log("final ERR", String(e).slice(0,200)); }
await q.close();
