import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const S=path.resolve("verification/daynight-v1/samples"); const F=path.join(outDir,"roundfix"); fs.mkdirSync(path.join(F,"main"),{recursive:true});
for(const n of ["appendix.pdf","图的遍历.md"]) fs.copyFileSync(path.join(S,n),path.join(F,"main",n));
const prof=path.join(outDir,"profiles","roundrepro"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.join(F,"main","图的遍历.md")],tag:"roundrepro"});
await q.waitFor(`!!document.querySelector('.reader.is-active .prose')`); await q.metrics(1320,860,1); await sleep(900);
spawn(exe,[path.join(F,"main","appendix.pdf")],{stdio:"ignore",cwd:outDir,env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:q.profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port} --remote-debugging-address=127.0.0.1`}}).unref();
await q.waitFor(`(() => { const a=document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim()==='appendix.pdf'; })()`,{timeout:20000}); await sleep(700);
await q.click(".reader.is-active .side-brand"); await q.waitFor(`!!document.querySelector('.home')`); await sleep(500);
await q.evalJS(`(() => { const c=[...document.querySelectorAll('.continue-card')].find(x=>/appendix\\.pdf/.test(x.innerText||'')); (c?.querySelector('.cc-preview')||c)?.click(); return !!c; })()`);
await q.waitFor(`(() => { const a=document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim()==='appendix.pdf'; })()`,{timeout:15000}); await sleep(400);
console.log("before", await q.evalJS(`JSON.stringify((()=>{const c=document.querySelector('.reader.is-active .reader-main'); const cr=c.querySelector('.content'); const crr=cr.getBoundingClientRect(); return {kids:[...c.children].map(e=>({cls:e.className,id:e.dataset?.testid||null,top:Math.round(e.getBoundingClientRect().top),h:Math.round(e.getBoundingClientRect().height),txt:(e.innerText||').slice(0,30)})), contentTop:Math.round(crr.top), stackTop:Math.round(cr.querySelector('.pdf-stack')?.getBoundingClientRect().top||0), scrollTop:c.scrollTop, stackKids:[...cr.querySelectorAll('.pdf-page')].map(e=>Math.round(e.getBoundingClientRect().top))};})())`));
await q.evalJS(`(() => { const el=document.querySelector('.reader.is-active .page-input'); el.focus(); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(el,'5'); el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
const base={key:"Enter",code:"Enter",windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,modifiers:0};
await q.send("Input.dispatchKeyEvent",{...base,type:"rawKeyDown"}); await q.send("Input.dispatchKeyEvent",{...base,type:"char",text:"\r"}); await q.send("Input.dispatchKeyEvent",{...base,type:"keyUp"});
const snap=async(ms)=>console.log(ms, await q.evalJS(`JSON.stringify((()=>{const r=document.querySelector('.reader.is-active'); const c=r.querySelector('.reader-main.content'); const cr=c.getBoundingClientRect(); const sh=[...r.querySelectorAll('.pdf-sheet')].map((s,i)=>{const b=s.getBoundingClientRect(); return {p:i+1,top:Math.round(b.top),h:Math.round(b.height),w:Math.round(b.width),vis:+(Math.max(0,Math.min(b.bottom,cr.bottom)-Math.max(b.top,cr.top))/b.height).toFixed(2)};}); return {scrollTop:Math.round(c.scrollTop),max:Math.round(c.scrollHeight-c.clientHeight),crumb:r.querySelector('.doc-crumb')?.textContent,zoom:r.querySelector('.zoom-readout')?.textContent,sh};})())`));
for(const ms of [0,100,300,600,1000,2000]){ await sleep(ms===0?0:ms-(globalThis.last||0)); globalThis.last=ms; await snap(ms); }
await q.close();

