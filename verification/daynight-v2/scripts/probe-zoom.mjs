// Diagnostic probe: frame-by-frame layout/measurement trace for the PDF zoom jump on old exe.
import path from "node:path";
import fs from "node:fs";
import { launchQuire, parseArgs, writeJson, benchPdf, repoRoot, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = args.exe || path.join(repoRoot, "builds/0.2.0-daynight-local1/quire.exe");
const outDir = args["out-dir"] || path.join(repoRoot, "verification/daynight-v2/evidence/pre");
const label = args.label || "probe-zoom";
const q = await launchQuire({ exe, outDir, files: [benchPdf], tag: label });

try {
  await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-page').length === 200`, { timeout: 25000, label: "200 pages" });
  await q.waitFor(`(() => { const img=document.querySelector('.reader.is-active .pdf-page img'); return !!img && img.complete && img.naturalWidth>0; })()`, { timeout: 30000, label: "first bitmap" });
  await sleep(500);

  // Ctrl+0 -> 100%
  await q.key("0", { ctrl: true, code: "Digit0", windowsVirtualKeyCode: 48 });
  await sleep(350);
  // Ctrl+G -> type 100 -> Enter
  await q.key("g", { ctrl: true, code: "KeyG", windowsVirtualKeyCode: 71 });
  await sleep(120);
  await q.evalJS(`(() => { const i=document.querySelector('.reader.is-active .page-input'); i.focus(); i.select(); return true; })()`);
  await q.typeText("100");
  await q.key("Enter", { code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(650);

  const before = await q.evalJS(`(() => {
    const r=document.querySelector('.reader.is-active');
    const c=r.querySelector('.content'); const rr=c.getBoundingClientRect();
    const pgs=[...r.querySelectorAll('.pdf-page')];
    const p100=pgs[99].querySelector('.pdf-sheet').getBoundingClientRect();
    return {zoom:r.querySelector('.zoom-pct')?.textContent.trim(), input:r.querySelector('.page-input')?.value,
      scroll:c.scrollTop, sheet100:{top:p100.top, height:p100.height, styleH:pgs[99].querySelector('.pdf-sheet').style.height},
      content:{top:rr.top,height:rr.height,clientHeight:c.clientHeight}};
  })()`);

  // Install frame recorder + getBoundingClientRect tracer.
  await q.evalJS(`(() => {
    window.__trace = { frames: [], gbr: [], events: [] };
    window.__traceOn = false;
    const origGBR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function() {
      const rect = origGBR.call(this);
      if (window.__traceOn && (this.classList?.contains('pdf-page') || this.classList?.contains('content'))) {
        const sheet = this.querySelector?.(':scope > .pdf-sheet');
        window.__trace.gbr.push({
          t: Math.round(performance.now()*10)/10,
          cls: this.className,
          page: this.dataset?.page ?? null,
          top: Math.round(rect.top*10)/10,
          height: Math.round(rect.height*10)/10,
          styleH: sheet?.style.height ?? null,
          scroll: this.classList.contains('content') ? this.scrollTop : document.querySelector('.reader.is-active .content')?.scrollTop,
        });
      }
      return rect;
    };
    const rec = () => {
      if (!window.__traceOn) return;
      const r = document.querySelector('.reader.is-active');
      if (!r) { requestAnimationFrame(rec); return; }
      const c = r.querySelector('.content');
      const rr = c.getBoundingClientRect();
      const pgs = [...r.querySelectorAll('.pdf-page')];
      const vis = pgs.flatMap((p,i) => {
        const sheet = p.querySelector('.pdf-sheet');
        const b = (sheet || p).getBoundingClientRect();
        const h = Math.max(0, Math.min(b.bottom, rr.bottom) - Math.max(b.top, rr.top));
        return h > 1 ? [[i+1, Math.round(b.top*10)/10, Math.round(b.height*10)/10, Math.round(h*10)/10]] : [];
      });
      const s100 = pgs[99]?.querySelector('.pdf-sheet');
      const b100 = s100?.getBoundingClientRect();
      window.__trace.frames.push({
        t: Math.round(performance.now()*10)/10,
        scroll: Math.round(c.scrollTop*10)/10,
        zoom: r.querySelector('.zoom-pct')?.textContent.trim(),
        input: r.querySelector('.page-input')?.value,
        p100: s100 ? { top: Math.round(b100.top*10)/10, height: Math.round(b100.height*10)/10, styleH: s100.style.height } : null,
        vis,
      });
      requestAnimationFrame(rec);
    };
    window.__traceOn = true;
    requestAnimationFrame(rec);
    return true;
  })()`);

  // Real keyboard Ctrl+= (Equal key, ctrl modifier).
  await q.evalJS(`(window.__trace.events.push({t:performance.now(), name:'before-key'}), true)`);
  await q.key("=", { ctrl: true, code: "Equal", windowsVirtualKeyCode: 187 });
  await q.evalJS(`(window.__trace.events.push({t:performance.now(), name:'after-key-dispatch'}), true)`);
  await sleep(1600);

  const trace = await q.evalJS(`(() => { window.__traceOn = false; return window.__trace; })()`);
  const after = await q.evalJS(`(() => {
    const r=document.querySelector('.reader.is-active');
    const c=r.querySelector('.content');
    const pgs=[...r.querySelectorAll('.pdf-page')];
    const b=pgs[99].querySelector('.pdf-sheet').getBoundingClientRect();
    return {zoom:r.querySelector('.zoom-pct')?.textContent.trim(), input:r.querySelector('.page-input')?.value,
      scroll:c.scrollTop, sheet100:{top:b.top, height:b.height, styleH:pgs[99].querySelector('.pdf-sheet').style.height}};
  })()`);

  // Toolbar button zoom too
  const tbBefore = await q.evalJS(`document.querySelector('.reader.is-active .zoom-pct')?.textContent.trim()`);
  await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const b=[...r.querySelectorAll('.pdf-tools button')].find(x=>/放大/.test((x.getAttribute('aria-label')||'')+(x.title||'')+(x.textContent||''))); b?.click(); return !!b; })()`);
  await sleep(1000);
  const tbAfter = await q.evalJS(`(() => { const r=document.querySelector('.reader.is-active'); const c=r.querySelector('.content'); const pgs=[...r.querySelectorAll('.pdf-page')]; const rr=c.getBoundingClientRect(); const vis=pgs.flatMap((p,i)=>{const s=p.querySelector('.pdf-sheet'); const b=s.getBoundingClientRect(); const h=Math.max(0,Math.min(b.bottom,rr.bottom)-Math.max(b.top,rr.top)); return h>1?[[i+1,Math.round(h)]]:[];}); return {zoom:r.querySelector('.zoom-pct')?.textContent.trim(), input:r.querySelector('.page-input')?.value, scroll:c.scrollTop, vis}; })()`);

  const result = { label, exe, profile: q.profile, before, after, toolbarZoom: { before: tbBefore, after: tbAfter }, events: trace.events, gbr: trace.gbr.slice(0, 120), frames: trace.frames.slice(0, 70) };
  writeJson(path.join(outDir, `${label}.json`), result);
  console.log(JSON.stringify({ before, after, toolbarZoom: result.toolbarZoom, frameCount: trace.frames.length, gbrCount: trace.gbr.length }));
  console.log("FRAMES(first 12 after change):");
  const firstChangeIdx = trace.frames.findIndex((f) => f.zoom !== before.zoom);
  console.log(JSON.stringify(trace.frames.slice(Math.max(0, firstChangeIdx - 2), Math.max(0, firstChangeIdx - 2) + 12), null, 1));
  console.log("GBR calls around zoom:");
  console.log(JSON.stringify(trace.gbr.slice(0, 24), null, 1));
} finally {
  await q.close();
}