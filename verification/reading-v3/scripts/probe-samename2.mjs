import { launchQuire, sleep, ensureDirs } from "../../daynight-v2/scripts/harness.mjs";
import path from "node:path"; import fs from "node:fs";
const exe=path.resolve("builds/0.2.0-reading-v3/quire.exe"); const outDir=path.resolve("verification/reading-v3/evidence/probe");
const work=path.join(outDir,"work3"); const A=path.join(work,"a","notes.docx"), B=path.join(work,"b","notes.docx");
const prof=path.join(outDir,"profiles","docx-samename");
const q=await launchQuire({exe,outDir,profile:prof,files:[A,B],tag:"snrun2"}); await q.metrics(1320,860,1); await sleep(3200);
async function clickAt(x,y,ms=250){ await q.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}); await q.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await q.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); await sleep(ms); }
console.log("html", await q.evalJS(`JSON.stringify([...document.querySelectorAll('.tb-tab')].map(t=>({c:t.className,txt:t.innerText.slice(0,20),r:t.getBoundingClientRect().toJSON()})))`));
console.log("B", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await clickAt(55,24,1200);
console.log("after tabclick A", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
await q.screenshot(path.join(outDir,"samename-A.png"));
await q.click('[data-testid="sidebar-toggle"]'); await sleep(300); await q.click('[data-testid="side-tab-bookmarks"]'); await sleep(400);
console.log("A sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.screenshot(path.join(outDir,"samename-A-bookmarks.png"));
await clickAt(200,24,1200);
console.log("back B", await q.evalJS(`document.querySelector('.reader.is-active .crumb-second')?.textContent`));
console.log("B sidebar", await q.evalJS(`document.querySelector('.side-body')?.innerText`));
await q.close();
