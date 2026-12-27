import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe"); const samples=path.resolve("verification/reading-v3/samples"); const bench=path.resolve("verification/daynight-v1/data/bench-200.pdf");
const prof=path.join(outDir,"profiles","st-tabs3"); fs.rmSync(prof,{recursive:true,force:true});
const q=await launchQuire({exe,outDir,profile:prof,files:[bench,path.join(samples,"mixed.pdf")],tag:"sttabs3"}); await q.metrics(1320,860,1); await sleep(2000);
console.log("tabs", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.tb-tab')].map(t=>({txt:t.innerText.replace(/\\n/g,'|'),rect:(r=>({x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}))(t.getBoundingClientRect()), cls:t.className, parent:t.parentElement?.className})))`));
console.log("crumb", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"tabs3-start.png"));
await q.close();
