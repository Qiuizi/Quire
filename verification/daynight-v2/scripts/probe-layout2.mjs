import path from "node:path";
import { launchQuire, parseArgs, writeJson, benchPdf, repoRoot, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = args.exe || path.join(repoRoot, "builds/0.2.0-daynight-local1/quire.exe");
const outDir = args["out-dir"] || path.join(repoRoot, "verification/daynight-v2/evidence/pre");
const q = await launchQuire({ exe, outDir, files: [benchPdf], tag: "probe-layout2" });
try {
  await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-page').length === 200`, { timeout: 25000 });
  await sleep(500);
  const res = await q.evalJS(`(async () => {
    const out = {};
    // fresh div
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:0;top:0;width:100px;height:123px;';
    document.body.appendChild(d);
    out.fresh = { h: d.getBoundingClientRect().height, comp: getComputedStyle(d).height };
    d.style.height = '200px';
    out.freshImm = { h: d.getBoundingClientRect().height, comp: getComputedStyle(d).height };
    await Promise.resolve();
    out.freshMicro = { h: d.getBoundingClientRect().height, comp: getComputedStyle(d).height };
    await new Promise(r => setTimeout(r, 0));
    out.freshTask = { h: d.getBoundingClientRect().height, comp: getComputedStyle(d).height };

    const p = document.querySelectorAll('.reader.is-active .pdf-page')[10];
    const s = p.querySelector('.pdf-sheet');
    out.sheetBefore = { style: s.style.height, rect: s.getBoundingClientRect().height, comp: getComputedStyle(s).height, transition: getComputedStyle(s).transition, anims: s.getAnimations().length };
    s.style.height = '600px';
    out.sheetImm = { style: s.style.height, rect: s.getBoundingClientRect().height, comp: getComputedStyle(s).height };
    await Promise.resolve();
    out.sheetMicro = { style: s.style.height, rect: s.getBoundingClientRect().height, comp: getComputedStyle(s).height };
    await new Promise(r => setTimeout(r, 0));
    out.sheetTask = { style: s.style.height, rect: s.getBoundingClientRect().height, comp: getComputedStyle(s).height };
    d.remove();
    return out;
  })()`);
  writeJson(path.join(outDir, "probe-layout2.json"), res);
  console.log(JSON.stringify(res, null, 2));
} finally {
  await q.close();
}