// Minimal layout-read timing probe on old exe: does gBCR reflect inline height change immediately?
import path from "node:path";
import { launchQuire, parseArgs, writeJson, benchPdf, repoRoot, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = args.exe || path.join(repoRoot, "builds/0.2.0-daynight-local1/quire.exe");
const outDir = args["out-dir"] || path.join(repoRoot, "verification/daynight-v2/evidence/pre");
const q = await launchQuire({ exe, outDir, files: [benchPdf], tag: "probe-layout" });

try {
  await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-page').length === 200`, { timeout: 25000 });
  await q.waitFor(`(() => { const img=document.querySelector('.reader.is-active .pdf-page img'); return !!img && img.complete && img.naturalWidth>0; })()`, { timeout: 30000 });
  await sleep(400);

  // 1. Direct task style mutation then immediate gBCR.
  const direct = await q.evalJS(`(() => {
    const p=document.querySelectorAll('.reader.is-active .pdf-page')[10];
    const s=p.querySelector('.pdf-sheet');
    const before={style:s.style.height, rect:s.getBoundingClientRect().height, computed:getComputedStyle(s).height};
    s.style.height='700px';
    const imm={style:s.style.height, rect:s.getBoundingClientRect().height, pageRect:p.getBoundingClientRect().height, computed:getComputedStyle(s).height};
    return {before, imm};
  })()`);

  // 2. MutationObserver callback timing (same as layout effect: right after style mutation, before next task)
  const mo = await q.evalJS(`(async () => {
    const p=document.querySelectorAll('.reader.is-active .pdf-page')[10];
    const s=p.querySelector('.pdf-sheet');
    s.style.height='';
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    return await new Promise(resolve => {
      const out=[];
      const obs=new MutationObserver(() => {
        out.push({where:'mo-sync', style:s.style.height, rect:s.getBoundingClientRect().height, pageRect:p.getBoundingClientRect().height, computed:getComputedStyle(s).height});
        queueMicrotask(()=>out.push({where:'microtask', style:s.style.height, rect:s.getBoundingClientRect().height, pageRect:p.getBoundingClientRect().height}));
        requestAnimationFrame(()=>{
          out.push({where:'raf1', style:s.style.height, rect:s.getBoundingClientRect().height, pageRect:p.getBoundingClientRect().height, computed:getComputedStyle(s).height});
          requestAnimationFrame(()=>{
            out.push({where:'raf2', style:s.style.height, rect:s.getBoundingClientRect().height, pageRect:p.getBoundingClientRect().height, computed:getComputedStyle(s).height});
            obs.disconnect(); resolve(out);
          });
        });
      });
      obs.observe(s, {attributes:true, attributeFilter:['style']});
      s.style.height='710px';
    });
  })()`);

  // 3. React zoom with MutationObserver capture
  await q.key("0", { ctrl: true, code: "Digit0", windowsVirtualKeyCode: 48 });
  await sleep(350);
  await q.key("g", { ctrl: true, code: "KeyG", windowsVirtualKeyCode: 71 });
  await sleep(100);
  await q.evalJS(`(() => { const i=document.querySelector('.reader.is-active .page-input'); i.focus(); i.select(); return true; })()`);
  await q.typeText("100");
  await q.key("Enter", { code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(600);

  await q.evalJS(`(() => {
    window.__moTrace = [];
    const p=document.querySelectorAll('.reader.is-active .pdf-page')[99];
    const s=p.querySelector('.pdf-sheet'); const c=document.querySelector('.reader.is-active .content');
    const obs=new MutationObserver(() => {
      if (s.style.height === '612px') return;
      const rect=s.getBoundingClientRect();
      window.__moTrace.push({t:Math.round(performance.now()*10)/10, ev:'style-mo', style:s.style.height, rect:Math.round(rect.height*10)/10, scroll:c.scrollTop});
    });
    obs.observe(s,{attributes:true,attributeFilter:['style']});
    window.__moObs=obs;
  })()`);
  await q.key("=", { ctrl: true, code: "Equal", windowsVirtualKeyCode: 187 });
  await sleep(1200);
  const zoomTrace = await q.evalJS(`(() => { window.__moObs?.disconnect(); return window.__moTrace; })()`);

  writeJson(path.join(outDir, "probe-layout.json"), { direct, mo, zoomTrace });
  console.log(JSON.stringify({ direct, mo, zoomTrace }, null, 2));
} finally {
  await q.close();
}