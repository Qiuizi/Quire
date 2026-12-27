import { launchQuire, sleep } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs"; import { spawn, execFileSync } from "node:child_process";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const S=path.resolve("verification/daynight-v1/samples");
const order=["slides.pdf","club.docx","club.xlsx","gbk.txt","walk.md","club.pptx","appendix.pdf","图的遍历.md"].map(n=>path.join(S,n));
const ps=(cmd)=>{ try{ return execFileSync("pwsh",["-NoProfile","-Command",cmd],{encoding:"utf8",timeout:15000}).trim(); }catch(e){ return "PSERR "+String(e.message).slice(0,120); } };
for(let round=1;round<=5;round++){
  const prof=path.join(outDir,"profiles","hangdiag-"+round); fs.rmSync(prof,{recursive:true,force:true});
  let q=null; let hung=false;
  try{
    q=await launchQuire({exe,outDir,profile:prof,files:[path.join(S,"walk.md")],tag:"hangdiag-"+round});
    await q.waitFor(`!!document.querySelector('.reader.is-active')`,{timeout:20000});
    await q.metrics(1320,860,1); await sleep(300);
    for(const f of order){ const base=path.basename(f); const ts=Date.now(); spawn(exe,[f],{stdio:"ignore",cwd:outDir,env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:prof,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${q.port}`}}).on("error",()=>{}); try{ await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`,{timeout:15000,label:"open "+base}); console.log(`R${round} opened ${base} in ${Date.now()-ts}ms`); }catch(e){ hung=true; console.log(`R${round} HANG at ${base} after ${Date.now()-ts}ms: ${String(e).slice(0,140)}`); break; } await sleep(base.endsWith(".docx")||base.endsWith(".pptx")||base.endsWith(".xlsx")?1500:700); }
    if(hung){
      console.log("DIAG procs:", ps(`Get-Process -Name quire,msedgewebview2 -ErrorAction SilentlyContinue | Sort-Object CPU -Descending | Select-Object -First 12 Id,ProcessName,CPU,WorkingSet64,Threads,Responding,MainWindowTitle | ForEach-Object { "$($_.Id) $($_.ProcessName) cpu=$([math]::Round($_.CPU,1)) ws=$([math]::Round($_.WorkingSet64/1MB)) threads=$($_.Threads.Count) resp=$($_.Responding) title=$($_.MainWindowTitle)" }`));
      try{ const r=await fetch(`http://127.0.0.1:${q.port}/json/list`); console.log("DIAG /json:", (await r.text()).slice(0,500)); }catch(e){ console.log("DIAG /json ERR", String(e).slice(0,120)); }
      // fresh websocket eval
      try{
        const list=await (await fetch(`http://127.0.0.1:${q.port}/json/list`)).json(); const page=list.find(t=>t.type==="page"&&t.url.startsWith("http"));
        if(page){ const ws=new WebSocket(page.webSocketDebuggerUrl); const res=await new Promise((resolve)=>{ const t=setTimeout(()=>resolve("TIMEOUT3s"),3000); ws.onopen=()=>ws.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression:"1+1"}})); ws.onmessage=(ev)=>{ clearTimeout(t); resolve(String(ev.data).slice(0,200)); }; ws.onerror=(e)=>{ clearTimeout(t); resolve("WSERR"); }; }); console.log("DIAG fresh ws eval:", res); try{ws.close();}catch{} }
      }catch(e){ console.log("DIAG fresh ws ERR", String(e).slice(0,120)); }
      console.log("DIAG quire webview procs:", ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*hangdiag-${round}*' } | Select-Object ProcessId,@{n='type';e={ if($_.CommandLine -match '--type=([a-z-]+)'){$Matches[1]}else{'main'} }},@{n='cmd';e={$_.CommandLine.Length}} | Format-Table -HideTableHeaders | Out-String`));
    } else console.log(`R${round} ALL OK`);
  }catch(e){ console.log(`R${round} ERR`, String(e).slice(0,200)); }
  try{ await q?.close(); }catch{}
  await sleep(1800);
}
