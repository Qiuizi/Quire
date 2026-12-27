import { launchQuire, sleep, ensureDirs, pwsh } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const prof=path.join(outDir,"profiles","pdf-probe4"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[path.resolve("verification/reading-v3/samples/mixed.pdf")],tag:"pdfprobe4"});
await q.metrics(1320,860,1);
await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-text-layer span').length > 100`,{timeout:20000}); await sleep(400);
const box = await q.evalJS(`(() => { const ss=[...document.querySelectorAll('.reader.is-active .pdf-text-layer span')]; const full=ss.map(s=>s.textContent).join(''); const start=full.indexOf('Second paragraph'); const end=full.indexOf('中文文字。')+5; let pos=0,a,b; for(const s of ss){const len=s.textContent.length; if(a==null && start>=pos && start<pos+len){const r=s.getBoundingClientRect(); a={x:r.left+1,y:r.top+r.height*0.65};} if(b==null && end>pos && end<=pos+len){const r=s.getBoundingClientRect(); b={x:r.right-1,y:r.top+r.height*0.65};} pos+=len;} return {a,b}; })()`);
const {a,b}=box;
await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:a.x,y:a.y});
await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x:a.x,y:a.y,button:'left',clickCount:1});
for(let i=1;i<=12;i++){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:a.x+(b.x-a.x)*i/12,y:a.y+(b.y-a.y)*i/12,button:'left',buttons:1}); await sleep(25); }
await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:b.x,y:b.y,button:'left',clickCount:1}); await sleep(250);
console.log("native selection:", await q.evalJS(`getSelection().toString()`));
console.log("extract:", await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); return window.__quireExtract ? '' : ''; })()`));
await q.key('c',{code:'KeyC',windowsVirtualKeyCode:67,ctrl:true}); await sleep(400);
const clip = pwsh('Get-Clipboard -Raw');
console.log("clipboard:", JSON.stringify(clip));
await q.close();
