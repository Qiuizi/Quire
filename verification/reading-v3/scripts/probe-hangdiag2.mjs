import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const S=path.resolve("verification/daynight-v1/samples");
const order=["slides.pdf","club.docx","club.xlsx","gbk.txt","walk.md","club.pptx","appendix.pdf","图的遍历.md"].map(n=>path.join(S,n));
const freshEval=async(port,expr)=>{ const list=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const page=list.find(t=>t.type==="page"&&t.url.startsWith("http")); if(!page) return {page:null}; const ws=new WebSocket(page.webSocketDebuggerUrl); return await new Promise((resolve)=>{ const t=setTimeout(()=>resolve({timeout:true,id:page.id}),2500); ws.onopen=()=>ws.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression:expr,returnByValue:true}})); ws.onmessage=(ev)=>{ clearTimeout(t); try{ const m=JSON.parse(ev.data); resolve({id:page.id,val:m.result?.result?.value}); }catch{ resolve({raw:String(ev.data).slice(0,80)}); } }; ws.onerror=()=>{clearTimeout(t); resolve({wserr:true,id:page.id});}; }); };
for(let round=1;round<=5;round++){
  const prof=path.join(outDir,"profiles","hangdiag2-"+round); fs.rmSync(prof,{recursive:true,force:true});
  let q=null;
  try{
    q=await launchQuire({exe,outDir,profile:prof,files:[path.join(S,"walk.md")],tag:"hangdiag2-"+round});
    await q.waitFor(`!!document.querySelector('.reader.is-active')`,{timeout:20000});
    const token="TK"+round+"-"+Date.now(); await q.evalJS(`window.__probeToken=${JSON.stringify(token)}; 1`);
    await q.metrics(1320,860,1); await sleep(300);
    let failedBase=null;
    for(const f of order){ const base=path.basename(f); spawn(exe,[f],{stdio:"ignore",cwd:outDir,env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}}).on("error",()=>{}); try{ await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`,{timeout:8000,label:"open "+base}); }catch(e){ failedBase=base; console.log(`R${round} HANG at ${base}`); break; } await sleep(base.endsWith(".docx")||base.endsWith(".pptx")||base.endsWith(".xlsx")?1500:700); }
    if(failedBase){
      const fresh=await freshEval(q.port,`JSON.stringify({token:window.__probeToken, tab:document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent})`);
      console.log("  fresh:", JSON.stringify(fresh));
      const old=await Promise.race([q.evalJS(`JSON.stringify({token:window.__probeToken, rs:'ok'})`).then(v=>({val:v})).catch(e=>({err:String(e).slice(0,80)})), new Promise(r=>setTimeout(()=>r("OLD-TIMEOUT5s"),5000))]);
      console.log("  old after fresh:", JSON.stringify(old));
    } else console.log(`R${round} ALL OK`);
  }catch(e){ console.log(`R${round} ERR`, String(e).slice(0,160)); }
  try{ await q?.close(); }catch{}
  await sleep(1500);
}
