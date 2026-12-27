import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samp=path.resolve("verification/daynight-v1/samples");
const prof=path.join(outDir,"profiles","tabdom"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.join(samp,"walk.md")],tag:"tabdom"}); await sleep(1300);
const dump=async(label)=>console.log(label, await q.evalJS(`(() => { const ts=[...document.querySelectorAll('.tb-tabs')]; return JSON.stringify({tbTabs:ts.length, per:ts.map(x=>x.children.length), tab:document.querySelectorAll('.tb-tab').length, main:document.querySelectorAll('.tb-tab-main').length, names:[...document.querySelectorAll('.tb-tab-name')].map(n=>n.textContent.trim()), parents: ts.map(x=>x.parentElement?.className+'|'+(x.parentElement?.parentElement?.className||''))}); })()`));
await dump("after launch");
for (const f of ["network.md","utf-16.txt"]) {
  spawn(exe,[path.join(samp,f)],{stdio:"ignore",cwd:process.cwd(),env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}});
  await sleep(1400); await dump("after "+f);
}
await q.close();
