import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const S=path.resolve("verification/daynight-v1/samples"); const F=path.join(outDir,"roundfix");
const prof=path.join(outDir,"profiles","returnwait"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.join(F,"main","图的遍历.md")],tag:"returnwait"});
await q.waitFor(`!!document.querySelector('.reader.is-active .prose')`); await q.metrics(1320,860,1); await sleep(900);
spawn(exe,[path.join(F,"main","appendix.pdf")],{stdio:"ignore",cwd:outDir,env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:q.profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port} --remote-debugging-address=127.0.0.1`}}).unref();
await q.waitFor(`(() => { const a=document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim()==='appendix.pdf'; })()`,{timeout:20000}); await sleep(700);
const dump=async(tag)=>console.log(tag, await q.evalJS(`JSON.stringify((()=>{const r=document.querySelector('.reader.is-active'); const c=r.querySelector('.reader-main.content'); const sh=r.querySelector('.pdf-sheet'); const b=sh?.getBoundingClientRect(); return {cw:c?.clientWidth, style:sh?.getAttribute('style'), rect:b?Math.round(b.width):0, zoom:r.querySelector('.zoom-pct')?.textContent, tab:r.querySelector('.tb-tab.active .tb-tab-name')?.textContent};})())`));
await dump("first open");
await q.click(".reader.is-active .side-brand"); await q.waitFor(`!!document.querySelector('.home')`); await sleep(500);
await q.evalJS(`(() => { const c=[...document.querySelectorAll('.continue-card')].find(x=>/appendix\\.pdf/.test(x.innerText||'')); (c?.querySelector('.cc-preview')||c)?.click(); return !!c; })()`);
await q.waitFor(`(() => { const a=document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim()==='appendix.pdf'; })()`,{timeout:15000});
for (const ms of [0,100,300,600,1200,2500]) { await sleep(ms===0?0:100); await dump("t+"+ms); }
await q.metrics(1321,860,1); await sleep(600); await dump("after resize+1"); await q.close();

