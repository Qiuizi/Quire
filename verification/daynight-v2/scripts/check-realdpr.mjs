// Real system DPR record (no CDP Emulation.setDeviceMetricsOverride): reader & home light/dark screenshots and key geometry.
// Usage: node verification/daynight-v2/scripts/check-realdpr.mjs --exe <exe> --out <batch2 dir>
import fs from "node:fs";
import path from "node:path";
import { launchQuire, parseArgs, ensureDirs, writeJson, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = path.resolve(args.exe || path.join("builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.out || path.join("verification", "daynight-v2", "evidence", "batch2"));
const shots = path.join(outDir, "shots");
ensureDirs(outDir); ensureDirs(shots);
const fixture = path.join(outDir, "fixtures", "main", "图的遍历.md");
const profile = path.join(outDir, "profiles", "b2-realdpr");
const rec = { name: "real-system-dpr", startedAt: new Date().toISOString(), exe, profile, emulation: false, checks: [], data: {} };
const raf = (q, ms = 250) => q.evalJS(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${ms}))))`);
const add = (id, ok, detail) => rec.checks.push({ id, ok: !!ok, detail });
let q = null;
try {
  q = await launchQuire({ exe, outDir, profile, files: [fixture], tag: "realdpr" });
  await q.waitFor(`document.querySelectorAll('.reader.is-active .side-outline').length >= 7`, { timeout: 20000 });
  await raf(q, 600);
  const env = JSON.parse(await q.evalJS(`JSON.stringify({ innerW: innerWidth, innerH: innerHeight, outerW: outerWidth, outerH: outerHeight, dpr: devicePixelRatio, screenW: screen.width, screenH: screen.height, screenDpr: window.screen.devicePixelRatio || devicePixelRatio, theme: document.documentElement.dataset.theme })`));
  rec.data.env = env;
  const measureReader = async () => JSON.parse(await q.evalJS(`JSON.stringify((() => {
    const r = document.querySelector('.reader.is-active'); const B = (sel) => { const e = r.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: +(b.x * devicePixelRatio).toFixed(1), y: +(b.y * devicePixelRatio).toFixed(1), w: +(b.width * devicePixelRatio).toFixed(1), h: +(b.height * devicePixelRatio).toFixed(1) }; };
    const b = (sel) => { const e = r.querySelector(sel); if (!e) return null; const x = e.getBoundingClientRect(); return { x: +x.x.toFixed(1), y: +x.y.toFixed(1), w: +x.width.toFixed(1), h: +x.height.toFixed(1) }; };
    return { innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme, sidebar: b('.sidebar.reader-side'), docbar: b('.docbar'), prose: b('.prose'), h1: b('.prose h1'), p: b('.prose p'), lake: b('.sidebar-lake'), pixels: { sidebar: B('.sidebar.reader-side'), docbar: B('.docbar'), prose: B('.prose'), h1: B('.prose h1') } };
  })())`));
  const setReaderTheme = async (want) => {
    for (let i = 0; i < 2; i++) {
      if ((await q.evalJS(`document.documentElement.dataset.theme || ''`)) === want) return;
      await q.click(".reader.is-active [data-testid=more-toggle]"); await sleep(220);
      await q.click(".reader.is-active [data-testid=theme-toggle]"); await sleep(380);
      await q.evalJS(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true })()`); await sleep(200);
    }
  };
  await setReaderTheme("light");
  const readerLight = await measureReader();
  await q.screenshot(path.join(shots, "09-real-system-reader-light.png"));
  await setReaderTheme("dark");
  const readerDark = await measureReader();
  await q.screenshot(path.join(shots, "10-real-system-reader-dark.png"));
  await q.click(".reader.is-active .side-brand");
  await q.waitFor(`!!document.querySelector('.home')`, { timeout: 10000 });
  await raf(q, 400);
  const setHomeTheme = async (want) => {
    for (let i = 0; i < 2; i++) {
      if ((await q.evalJS(`document.documentElement.dataset.theme || ''`)) === want) return;
      await q.click(".titlebar-home [data-testid=theme-toggle]"); await sleep(380);
    }
  };
  const measureHome = async () => JSON.parse(await q.evalJS(`JSON.stringify((() => {
    const b = (sel) => { const e = document.querySelector(sel); if (!e) return null; const x = e.getBoundingClientRect(); return { x: +x.x.toFixed(1), y: +x.y.toFixed(1), w: +x.width.toFixed(1), h: +x.height.toFixed(1) }; };
    return { innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme, sidebar: b('.home-sidebar'), content: b('.home-content'), previewTop: b('.continue-card .cc-preview'), header: b('.recent-head-row') };
  })())`));
  await setHomeTheme("light");
  const homeLight = await measureHome();
  await q.screenshot(path.join(shots, "11-real-system-home-light.png"));
  await setHomeTheme("dark");
  const homeDark = await measureHome();
  await q.screenshot(path.join(shots, "12-real-system-home-dark.png"));
  rec.data.readerLight = readerLight; rec.data.readerDark = readerDark; rec.data.homeLight = homeLight; rec.data.homeDark = homeDark;
  const pngDims = (file) => { const b = fs.readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
  rec.data.png = { readerLight: pngDims(path.join(shots, "09-real-system-reader-light.png")), homeLight: pngDims(path.join(shots, "11-real-system-home-light.png")) };
  const logicalOk = [readerLight, readerDark].every((m) => m.sidebar.w === 292 && m.docbar.y === 52 && m.docbar.h === 50 && Math.abs(m.prose.w - 828) <= 2 && Math.abs(m.prose.x - 380) <= 8 && Math.abs(m.h1.x - m.prose.x) <= 1);
  const pngOk = rec.data.png.readerLight.w === Math.round(env.innerW * env.dpr) && rec.data.png.readerLight.h === Math.round(env.innerH * env.dpr);
  add("real-system-no-emulation-measured", env.innerW >= 960 && env.dpr >= 1 && rec.data.png.readerLight.w > 0 && pngOk, { env, png: rec.data.png, pngOk });
  add("real-system-reader-logical-geometry", logicalOk, { light: { sidebar: readerLight.sidebar, docbar: readerLight.docbar, prose: readerLight.prose, h1: readerLight.h1 }, dark: { sidebar: readerDark.sidebar, docbar: readerDark.docbar, prose: readerDark.prose, h1: readerDark.h1 }, pixelsLight: readerLight.pixels });
  add("real-system-home-screens-two-themes", homeLight.theme === "light" && homeDark.theme === "dark" && !!homeLight.previewTop && !!homeDark.previewTop && homeLight.sidebar.w === 256, { light: homeLight, dark: homeDark });
  rec.ok = rec.checks.every((c) => c.ok);
} catch (e) { rec.error = String(e?.stack || e); rec.ok = false; }
finally { try { if (q) await q.close(); } catch {} }
rec.finishedAt = new Date().toISOString();
writeJson(path.join(outDir, "realdpr.json"), rec);
console.log(rec.ok ? "PASS" : "FAIL", "real-system-dpr", rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
console.log(JSON.stringify(rec.data.env));
process.exit(0);