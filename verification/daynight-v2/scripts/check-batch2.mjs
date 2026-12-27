// Batch-2 checks: home columns/preview/click/focus, cold-start covers, reader box-model/typography/lake/outline,
// theme round-trips, and screenshot evidence (1320×860 DPR1 emulated + real system DPR record).
// Usage: node verification/daynight-v2/scripts/check-batch2.mjs --exe <quire.exe> --out <dir> --tag new
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { launchQuire, parseArgs, samplesDir, ensureDirs, writeJson, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = path.resolve(args.exe || path.join("builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.out || path.join("verification", "daynight-v2", "evidence", "batch2"));
const tag = args.tag || "new";
const shots = path.join(outDir, "shots");
const fixDir = path.join(outDir, "fixtures");
ensureDirs(outDir); ensureDirs(shots); ensureDirs(fixDir);
const result = { tag, exe, startedAt: new Date().toISOString(), cases: {} };
const ev = async (q, fn, ...a) => JSON.parse(await q.evalJS(`JSON.stringify((${String(fn)})(...${JSON.stringify(a)}))`));
const rafWait = (q, ms = 200) => q.evalJS(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${ms}))))`);
const add = (rec, id, ok, detail) => { rec.checks.push({ id, ok: !!ok, detail }); };
const log = (...a) => console.log(...a);

/* ---------------- fixtures ---------------- */
const S = samplesDir;
const F = fixDir;
const fixtureFiles = {
  appendix: path.join(F, "main", "appendix.pdf"),
  walk: path.join(F, "main", "walk.md"),
  docx: path.join(F, "main", "club.docx"),
  pptx: path.join(F, "main", "club.pptx"),
  xlsx: path.join(F, "main", "club.xlsx"),
  slides: path.join(F, "main", "slides.pdf"),
  gbk: path.join(F, "main", "gbk.txt"),
  md: path.join(F, "main", "图的遍历.md"),
  deep: path.join(F, "deep", "团队资料", "2026年第四季度", "财务与运营与项目复盘归档", "年度总结与计划（最终修订版）.md"),
  notesA: path.join(F, "team", "notes.md"),
  notesB: path.join(F, "B", "notes.md"),
  archive: path.join(F, "旧资料", "2025", "archive.pdf"),
  layout: path.join(F, "layout-media.md"),
  longMd: path.join(F, "长目录样例.md"),
};
function prepFixtures() {
  const pairs = [
    ["appendix.pdf", fixtureFiles.appendix], ["walk.md", fixtureFiles.walk], ["club.docx", fixtureFiles.docx],
    ["club.pptx", fixtureFiles.pptx], ["club.xlsx", fixtureFiles.xlsx], ["slides.pdf", fixtureFiles.slides],
    ["gbk.txt", fixtureFiles.gbk], ["图的遍历.md", fixtureFiles.md],
  ];
  for (const [src, dst] of pairs) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(S, src), dst); }
  fs.mkdirSync(path.dirname(fixtureFiles.deep), { recursive: true });
  fs.copyFileSync(path.join(S, "network.md"), fixtureFiles.deep);
  fs.mkdirSync(path.dirname(fixtureFiles.notesA), { recursive: true });
  fs.copyFileSync(path.join(S, "walk.md"), fixtureFiles.notesA);
  fs.mkdirSync(path.dirname(fixtureFiles.notesB), { recursive: true });
  fs.copyFileSync(path.join(S, "图的遍历.md"), fixtureFiles.notesB);
  fs.mkdirSync(path.dirname(fixtureFiles.archive), { recursive: true });
  fs.copyFileSync(path.join(S, "slides.pdf"), fixtureFiles.archive);
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw5ZlQAAAABJRU5ErkJggg==";
  let layout = fs.readFileSync(fixtureFiles.layout, "utf8");
  if (!layout.includes("长文补充")) {
    layout += "\n\n## 03 长文补充\n\n" + Array.from({ length: 28 }, (_, i) => `这是用于让正文出现纵向滚动条的第 ${i + 1} 段说明文字，保持列宽一致并验证图片、表格与段落的左边界。`).join("\n\n");
    fs.writeFileSync(fixtureFiles.layout, layout, "utf8");
  }
  if (!fs.existsSync(fixtureFiles.longMd)) {
    const parts = ["# 长目录排版样例", "", "本文件用于验收长目录滚动、局部遮衬与目录数字可读性。", ""];
    for (let i = 1; i <= 12; i++) {
      const n = String(i).padStart(2, "0");
      parts.push(`## ${n} 第 ${i} 章 长目录条目`, "", `第 ${i} 章的正文段落。这里用来说明章节编号只给数字加主题强调，不改写原文。`, "");
      parts.push(`### ${i}.1 小节甲与湖景遮衬`, "", "小节段落，用于让正文足够长、目录足够多，便于检查滚动与遮衬。", "");
      parts.push(`### ${i}.2 小节乙与层级`, "", "小节段落，验证目录层级缩进与高亮状态。", "");
      if (i === 4) parts.push("| 名称 | 数值 | 说明 |", "| --- | --- | --- |", "| 甲 | 1 | 示例 |", "| 乙 | 2 | 示例 |", "");
      parts.push(`### ${i}.3 小节丙`, "", "末尾小节段落。", "");
    }
    fs.writeFileSync(fixtureFiles.longMd, parts.join("\n"), "utf8");
  }
}
prepFixtures();

const entriesSeed = (() => {
  const now = Date.now();
  return [
    { path: fixtureFiles.md, name: "图的遍历.md", kind: "md", size: 3456, at: now - 30 * 1000, dir: path.dirname(fixtureFiles.md), position: "读至 35%" },
    { path: fixtureFiles.appendix, name: "appendix.pdf", kind: "pdf", size: 12000, at: now - 5 * 60 * 1000, dir: path.dirname(fixtureFiles.appendix), position: "第 5 / 5 页" },
    { path: fixtureFiles.docx, name: "club.docx", kind: "docx", size: 22000, at: now - 42 * 60 * 1000, dir: path.dirname(fixtureFiles.docx) },
    { path: fixtureFiles.deep, name: path.basename(fixtureFiles.deep), kind: "md", size: 4000, at: now - 3 * 3600 * 1000, dir: path.dirname(fixtureFiles.deep), position: "读至 88%" },
    { path: fixtureFiles.notesA, name: "notes.md", kind: "md", size: 1800, at: now - 26 * 3600 * 1000, dir: path.dirname(fixtureFiles.notesA), position: "读至 12%" },
    { path: fixtureFiles.notesB, name: "notes.md", kind: "md", size: 1900, at: now - 3 * 24 * 3600 * 1000, dir: path.dirname(fixtureFiles.notesB) },
    { path: fixtureFiles.xlsx, name: "budget.xlsx", kind: "xlsx", size: 9000, at: now - 10 * 24 * 3600 * 1000, dir: "D:\\工作\\预算" },
    { path: fixtureFiles.archive, name: "archive.pdf", kind: "pdf", size: 8000, at: now - 400 * 24 * 3600 * 1000, dir: path.dirname(fixtureFiles.archive), position: "第 1 / 3 页" },
  ];
})();
const profileUnder = (name) => path.join(outDir, "profiles", name);

async function launchWithSeed(profileName, seedEntries, opts = {}) {
  const prof = profileUnder(profileName);
  let q = await launchQuire({ exe, outDir, profile: prof, files: opts.files || [], tag: profileName + "-seed" });
  await q.metrics(1320, 860, 1);
  await q.waitFor(`!!document.querySelector('.home, .reader.is-active')`, { timeout: 20000, label: "seed window" });
  await q.evalJS(`(() => { localStorage.setItem('quire.recent.v1', ${JSON.stringify(JSON.stringify(seedEntries || entriesSeed))}); localStorage.removeItem('quire.preferences.v1'); return true; })()`);
  await q.close();
  q = await launchQuire({ exe, outDir, profile: prof, files: [], tag: profileName });
  await q.waitFor(`!!document.querySelector('.home')`, { timeout: 20000, label: "home seeded" });
  await q.metrics(1320, 860, 1);
  await rafWait(q, 350);
  return q;
}
function openViaFile(q, file) {
  const child = spawn(exe, [file], {
    stdio: "ignore", cwd: outDir,
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: q.profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${q.port} --remote-debugging-address=127.0.0.1` },
  });
  child.unref();
}
async function goHome(q) {
  const hasBrand = await q.evalJS(`!!document.querySelector('.reader.is-active .side-brand')`);
  if (hasBrand) await q.click(".reader.is-active .side-brand");
  else {
    await q.click(".reader.is-active [data-testid=more-toggle]");
    await sleep(250);
    await q.evalJS(`(() => { const b = [...document.querySelectorAll('.reader.is-active button')].find(x => (x.textContent || '').trim() === '返回首页'); if (b) b.click(); return !!b; })()`);
  }
  await q.waitFor(`!!document.querySelector('.home')`, { timeout: 10000, label: "home" });
  await rafWait(q, 300);
}
async function pressKey(q, k, code, vk = 0, mods = 0) {
  const base = { key: k, code: code || k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
  if (k === "Enter") {
    await q.send("Input.dispatchKeyEvent", { ...base, type: "rawKeyDown" });
    await q.send("Input.dispatchKeyEvent", { ...base, type: "char", text: "\r" });
    await q.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  } else {
    await q.send("Input.dispatchKeyEvent", { ...base, type: "rawKeyDown" });
    await q.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  }
}
async function clickThemeToggleHome(q) {
  await q.click(".titlebar-home [data-testid=theme-toggle]");
  await rafWait(q, 380);
}
async function clickReaderTheme(q) {
  await q.click(".reader.is-active [data-testid=more-toggle]");
  await rafWait(q, 220);
  await q.click(".reader.is-active [data-testid=theme-toggle]");
  await rafWait(q, 380);
  await pressKey(q, "Escape", "Escape", 27);
  await rafWait(q, 150);
}
async function ensureReaderTheme(q, want) {
  for (let i = 0; i < 2; i++) {
    if ((await q.evalJS(`document.documentElement.dataset.theme`)) === want) return;
    await clickReaderTheme(q);
  }
}
async function ensureHomeTheme(q, want) {
  for (let i = 0; i < 2; i++) {
    if ((await q.evalJS(`document.documentElement.dataset.theme`)) === want) return;
    await clickThemeToggleHome(q);
  }
}

/* ================= Case 1: home columns ================= */
async function caseHomeColumns() {
  const rec = { name: "home-columns", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchWithSeed("b2-columns", entriesSeed);
    const configs = [[960, "light"], [960, "dark"], [1079, "light"], [1080, "light"], [1080, "dark"], [1320, "light"], [1320, "dark"], [1920, "light"], [1920, "dark"]];
    const rows = [];
    for (const [w, th] of configs) {
      await q.metrics(w, 860, 1);
      await q.evalJS(`document.documentElement.dataset.theme = ${JSON.stringify(th)}; true`);
      await rafWait(q, 180);
      await q.evalJS(`(() => { const hc = document.querySelector('.home-content'); if (hc) hc.scrollTop = hc.scrollHeight; document.querySelector('.recent-table')?.scrollIntoView({ block: 'center' }); return true; })()`);
      await rafWait(q, 220);
      const m = await ev(q, () => {
        const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); const st = getComputedStyle(e); return { x: +b.left.toFixed(2), y: +b.top.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), display: st.display, whiteSpace: st.whiteSpace, overflow: st.overflow, textOverflow: st.textOverflow, scrollW: e.scrollWidth, clientW: e.clientWidth, lh: parseFloat(st.lineHeight) || 0, text: (e.textContent || '').trim(), title: e.getAttribute('title') || '' }; };
        const head = document.querySelector('.recent-head-row');
        const rws = [...document.querySelectorAll('.recent-table .recent-row')];
        const hName = box(head?.querySelector('.recent-h-name'));
        const hDir = box(head?.querySelector('.recent-h-dir'));
        const hTime = box(head?.querySelector('.recent-h-time'));
        const hAction = box(head?.children?.[3]);
        const data = rws.map((r) => {
          const main = r.querySelector('.recent-main'); const mb = main?.getBoundingClientRect();
          const mbtn = r.querySelector(':scope > .home-menu-wrap > button[aria-haspopup="menu"]');
          return {
            file: box(r.querySelector('.recent-file')), dir: box(r.querySelector('.recent-dir')), time: box(r.querySelector('.recent-time')), main: box(main), menu: box(mbtn),
            name: r.querySelector('.recent-name')?.textContent.trim() || '', nameTitle: r.querySelector('.recent-name')?.getAttribute('title') || '',
            mainTitle: main?.getAttribute('title') || '', dirTitle: r.querySelector('.recent-dir')?.getAttribute('title') || '',
            menuInsideMain: !!(main && mbtn && main.contains(mbtn)), buttons: r.querySelectorAll('button').length,
          };
        });
        return {
          vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme, hScroll: document.documentElement.scrollWidth > innerWidth + 0.5,
          hName, hDir, hTime, hAction, data,
          nameAligned: data.every((r) => hName && r.file && Math.abs(hName.x - r.file.x) <= 2),
          dirAligned: data.every((r) => hDir && r.dir && Math.abs(hDir.x - r.dir.x) <= 2),
          timeAligned: data.every((r) => hTime && r.time && Math.abs(hTime.x - r.time.x) <= 2),
          dirHidden: hDir?.display === 'none' && data.every((r) => r.dir?.display === 'none'),
          dirShown: hDir?.display !== 'none' && data.every((r) => r.dir?.display !== 'none'),
          timeNoWrap: data.every((r) => r.time && r.time.whiteSpace === 'nowrap' && r.time.h <= Math.max(r.time.lh * 1.7, 24)),
          titlesOk: data.every((r) => r.mainTitle.length > 0 && r.nameTitle === r.name && r.dirTitle.length > 0),
          menuIndependent: data.every((r) => r.menu && r.menu.w > 20 && !r.menuInsideMain && r.buttons === 2 && r.menu.x > r.time.x + r.time.w - 1),
        };
      });
      m.cfg = { w, th };
      rows.push(m);
    }
    rec.data.rows = rows;
    const each = rows.every((r) => r.vw === r.cfg.w && r.theme === r.cfg.th && !r.hScroll && r.nameAligned && r.timeAligned && r.timeNoWrap && r.titlesOk && r.menuIndependent && (r.cfg.w <= 1079 ? r.dirHidden : (r.dirAligned && r.dirShown)));
    const dupNames = rows[0].data.filter((x) => x.name === "notes.md");
    const longDir = rows.find((r) => r.cfg.w === 1320)?.data.find((r) => r.name.includes("年度总结"));
    const shortDir = rows.find((r) => r.cfg.w === 1320)?.data.filter((r) => r.name === "notes.md").pop();
    add(rec, "widths-themes-columns-aligned", each, rows.map((r) => ({ cfg: r.cfg, vw: r.vw, hScroll: r.hScroll, nameAligned: r.nameAligned, dirAligned: r.dirAligned, timeAligned: r.timeAligned, dirHidden: r.dirHidden, dirShown: r.dirShown, timeNoWrap: r.timeNoWrap, titlesOk: r.titlesOk, menuIndependent: r.menuIndependent, hName: r.hName?.x, hDir: r.hDir?.x, hTime: r.hTime?.x, row0: { file: r.data[0]?.file?.x, dir: r.data[0]?.dir?.x, time: r.data[0]?.time?.x } })));
    add(rec, "rows-5-and-duplicate-names", rows.every((r) => r.data.length === 5) && dupNames.length === 2 && dupNames[0].mainTitle !== dupNames[1].mainTitle && dupNames[0].dirTitle !== dupNames[1].dirTitle, { count: rows[0].data.length, dupNames: dupNames.map((x) => ({ name: x.name, title: x.mainTitle, dirTitle: x.dirTitle })) });
    add(rec, "long-dir-ellipsis-full-title-short-dir-visible", !!longDir && longDir.dirTitle === path.dirname(fixtureFiles.deep) && longDir.mainTitle === fixtureFiles.deep && longDir.dir.scrollW >= longDir.dir.clientW && !!shortDir && shortDir.dirTitle === path.dirname(fixtureFiles.notesB), { longDir: longDir && { text: longDir.dir?.text, title: longDir.dirTitle, scrollW: longDir.dir?.scrollW, clientW: longDir.dir?.clientW, overflow: longDir.dir?.overflow, textOverflow: longDir.dir?.textOverflow }, shortDir: shortDir && { text: shortDir.dir?.text, title: shortDir.dirTitle } });
    const times = [...new Set(rows.find((r) => r.cfg.w === 1320)?.data.map((x) => x.time?.text) || [])];
    add(rec, "varied-time-labels", times.length >= 3, times);
    // 960 light list screenshot (synthetic fixture state at list position)
    await q.metrics(960, 640, 1);
    await q.evalJS(`document.documentElement.dataset.theme = 'light'; const hc = document.querySelector('.home-content'); if (hc) hc.scrollTop = hc.scrollHeight; document.querySelector('.recent-table')?.scrollIntoView({ block: 'center' }); true`);
    await rafWait(q, 300);
    await q.screenshot(path.join(shots, "05-home-960-list-light.png"));
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 2: home real preview ================= */
async function caseHomeRealPreview() {
  const rec = { name: "home-real-preview", ok: false, checks: [], data: {} };
  let q = null;
  try {
    const prof = profileUnder("b2-preview");
    q = await launchQuire({ exe, outDir, profile: prof, files: [fixtureFiles.walk], tag: "b2-preview" });
    await q.waitFor(`!!document.querySelector('.reader.is-active')`, { timeout: 20000 });
    await q.metrics(1320, 860, 1);
    const order = ["slides.pdf", "club.docx", "club.xlsx", "gbk.txt", "walk.md", "club.pptx", "appendix.pdf", "图的遍历.md"].map((n) => path.join(F, "main", n));
    for (const f of order) {
      openViaFile(q, f);
      const base = path.basename(f);
      await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === ${JSON.stringify(base)}; })()`, { timeout: 20000, label: "open " + base });
      await sleep(base.endsWith(".docx") || base.endsWith(".pptx") || base.endsWith(".xlsx") ? 1500 : 700);
    }
    await goHome(q);
    try { await q.waitFor(`!!document.querySelector('.continue-card .cc-thumb-img') && document.querySelector('.continue-card .cc-thumb-text') && document.querySelector('.continue-card .format-cover')`, { timeout: 9000, label: "3 preview kinds" }); } catch {}
    await rafWait(q, 500);
    const m = await ev(q, () => {
      const R = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1) }; };
      const cards = [...document.querySelectorAll('.continue-card')];
      const cardInfo = cards.map((c) => {
        const pv = c.querySelector('.cc-preview'); const img = c.querySelector('.cc-thumb-img'); const txt = c.querySelector('.cc-thumb-text'); const cov = c.querySelector('.format-cover');
        const pb = pv?.getBoundingClientRect();
        const title = txt?.querySelector('.ct-title'); const lines = txt?.querySelector('.ct-lines'); const line1 = txt?.querySelector('.ct-lines p');
        const tb = title?.getBoundingClientRect(); const lb = lines?.getBoundingClientRect(); const l1b = line1?.getBoundingClientRect();
        return {
          name: c.querySelector('.cc-name')?.textContent.trim() || '', preview: R(pv), kind: img ? 'img' : txt ? 'text' : cov ? 'cover' : 'none',
          img: img ? { natural: [img.naturalWidth, img.naturalHeight], rect: R(img), fit: getComputedStyle(img).objectFit, complete: img.complete } : null,
          text: txt ? { titleText: title?.textContent.trim() || '', titleRect: R(title), linesRect: R(lines), line1Rect: R(line1), titleX: tb?.left, linesX: lb?.left, gap: tb && lb ? +(lb.top - tb.bottom).toFixed(1) : null, topOffset: tb && pb ? +(tb.top - pb.top).toFixed(1) : null, linesTopOffset: l1b && pb ? +(l1b.top - pb.top).toFixed(1) : null, previewLeft: pb?.left } : null,
          cover: cov ? { ext: cov.querySelector('.fc-ext')?.textContent.trim(), name: cov.querySelector('.fc-name')?.textContent.trim(), cls: cov.className } : null,
        };
      });
      return {
        cards: cards.length, rows: document.querySelectorAll('.recent-row').length,
        card0: R(cards[0]), preview0: R(cards[0]?.querySelector('.cc-preview')), previewTop: cards[0]?.querySelector('.cc-preview')?.getBoundingClientRect().top,
        recentHead: R(document.querySelector('.recent-head-row')), recentHeadTop: document.querySelector('.recent-head-row')?.getBoundingClientRect().top,
        cardInfo,
      };
    });
    rec.data.measure = m;
    add(rec, "real-3-cards-5-rows", m.cards === 3 && m.rows === 5, { cards: m.cards, rows: m.rows, names: m.cardInfo.map((c) => c.name) });
    add(rec, "preview-top-y160-and-header-y530", Math.abs(m.previewTop - 160) <= 3 && Math.abs(m.recentHeadTop - 530) <= 4, { previewTop: m.previewTop, recentHeadTop: m.recentHeadTop, card0: m.card0, preview0: m.preview0, recentHead: m.recentHead });
    const tcard = m.cardInfo.find((c) => c.kind === "text");
    add(rec, "markdown-excerpt-left-compact", !!tcard && tcard.text && Math.abs(tcard.text.titleX - tcard.text.linesX) <= 1 && tcard.text.gap != null && tcard.text.gap <= 12 && tcard.text.topOffset != null && tcard.text.topOffset <= 45 && tcard.text.linesTopOffset <= 80, tcard?.text || null);
    const pcard = m.cardInfo.find((c) => c.kind === "img");
    add(rec, "pdf-real-first-screen-contain-not-cropped", !!pcard && pcard.img && pcard.img.complete && pcard.img.natural[0] > 0 && pcard.img.natural[1] > 0 && pcard.img.fit === "contain" && pcard.img.rect.left >= pcard.preview.left - 0.5 && pcard.img.rect.top >= pcard.preview.top - 0.5 && pcard.img.rect.bottom <= pcard.preview.bottom + 0.5, pcard || null);
    add(rec, "card-preview-kinds-distinct", new Set(m.cardInfo.map((c) => c.kind)).size >= 2 && m.cardInfo.some((c) => c.kind === "img") && m.cardInfo.some((c) => c.kind === "text"), m.cardInfo.map((c) => ({ name: c.name, kind: c.kind, ext: c.cover?.ext })));
    await q.evalJS(`document.documentElement.dataset.theme = 'light'; true`); await rafWait(q, 250);
    await q.screenshot(path.join(shots, "01-home-light-1320x860.png"));
    await clickThemeToggleHome(q);
    await q.screenshot(path.join(shots, "02-home-dark-1320x860.png"));
    const darkState = await q.evalJS(`({ theme: document.documentElement.dataset.theme, dpr: devicePixelRatio, w: innerWidth, h: innerHeight })`);
    add(rec, "home-dark-screenshot-state", darkState.theme === "dark" && darkState.w === 1320 && darkState.h === 860 && darkState.dpr === 1, darkState);
    await clickThemeToggleHome(q);
    rec.data.darkState = darkState;
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 3: cold-start covers ================= */
async function caseColdStart() {
  const rec = { name: "cold-start-covers", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchWithSeed("b2-cold", entriesSeed);
    const before = await ev(q, () => ({ recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map((x) => ({ path: x.path, at: x.at })), keys: Object.keys(localStorage).filter((k) => /thumb/i.test(k)), reader: !!document.querySelector('.reader.is-active'), theme: document.documentElement.dataset.theme }));
    const m = await ev(q, () => {
      const cards = [...document.querySelectorAll('.continue-card')];
      const covers = cards.map((c) => {
        const cov = c.querySelector('.format-cover');
        const pb = c.querySelector('.cc-preview')?.getBoundingClientRect();
        const cb = cov?.getBoundingClientRect();
        const st = cov ? getComputedStyle(cov) : null;
        return {
          name: c.querySelector('.cc-name')?.textContent.trim() || '', hasCover: !!cov, ext: cov?.querySelector('.fc-ext')?.textContent.trim() || null,
          covName: cov?.querySelector('.fc-name')?.textContent.trim() || null, label: cov?.querySelector('.fc-label')?.textContent.trim() || null,
          pos: cov?.querySelector('.fc-pos')?.textContent.trim() || null, kind: cov?.getAttribute('data-cover-kind') || null,
          bg: st?.backgroundColor || null, color: st?.color || null, fills: !!(pb && cb && cb.width > 50 && cb.height > 50 && Math.abs(cb.width - pb.width) <= 4 && Math.abs(cb.height - pb.height) <= 4),
          hasFakeImage: !!c.querySelector('img.cc-thumb-img, .cc-thumb-text'),
        };
      });
      return { cards: cards.length, rows: document.querySelectorAll('.recent-row').length, covers };
    });
    const recAfter = await ev(q, () => ({ recent: JSON.parse(localStorage.getItem('quire.recent.v1') || '[]').map((x) => ({ path: x.path, at: x.at })), keys: Object.keys(localStorage).filter((k) => /thumb/i.test(k)) }));
    rec.data = { before, m, recAfter };
    add(rec, "cold-start-3-cards-5-rows", m.cards === 3 && m.rows === 5, { cards: m.cards, rows: m.rows });
    const expected = entriesSeed.slice(0, 3);
    add(rec, "cold-covers-from-name-kind-progress-only", m.covers.every((c, i) => c.hasCover && c.covName === expected[i].name && c.fills && !c.hasFakeImage && c.ext && c.label && (expected[i].position ? c.pos === expected[i].position : c.pos === null)), m.covers);
    add(rec, "cold-covers-distinct", new Set(m.covers.map((c) => `${c.kind}|${c.ext}`)).size === 3, m.covers.map((c) => ({ name: c.name, kind: c.kind, ext: c.ext, label: c.label, pos: c.pos })));
    add(rec, "no-thumbs-persisted-no-auto-open-no-recent-change", before.keys.length === 0 && recAfter.keys.length === 0 && !before.reader && before.recent.length === entriesSeed.length && JSON.stringify(before.recent) === JSON.stringify(recAfter.recent), { thumbKeysBefore: before.keys, thumbKeysAfter: recAfter.keys, readerOpened: before.reader, recentBefore: before.recent.length, recentAfter: recAfter.recent.length });
    await q.screenshot(path.join(shots, "06-cold-start-1320x860.png"));
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 4: card click/focus/tab ================= */
async function caseHomeClickFocus() {
  const rec = { name: "home-click-focus", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchWithSeed("b2-click", entriesSeed);
    const struct = await ev(q, () => {
      const c = document.querySelector('.continue-card');
      const btns = [...c.querySelectorAll('button')];
      return { count: btns.length, nested: document.querySelectorAll('.continue-card button button').length, seq: btns.map((b) => (b.className || b.getAttribute('data-testid') || b.tagName) + '|' + (b.getAttribute('aria-label') || '') + '|' + (b.getAttribute('aria-pressed') || '')), previewTag: c.querySelector('.cc-preview')?.tagName, openTag: c.querySelector('.cc-open')?.tagName, metaTag: c.querySelector('.cc-meta-btn')?.tagName };
    });
    rec.data.struct = struct;
    add(rec, "no-nested-buttons-explicit-tab-order", struct.nested === 0 && struct.count === 4 && /cc-preview/.test(struct.seq[0]) && /cc-open/.test(struct.seq[1]) && /cc-meta-btn/.test(struct.seq[2]) && /cc-star/.test(struct.seq[3]), struct);
    // star independent: click, wait for React re-render, then inspect
    await q.evalJS(`(document.querySelector('.continue-card .cc-star').click(), true)`);
    await rafWait(q, 220);
    const fav0 = await q.evalJS(`(() => { const s = document.querySelector('.continue-card .cc-star'); return { pressed: s.getAttribute('aria-pressed'), reader: !!document.querySelector('.reader.is-active'), favs: JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]') }; })()`);
    await q.evalJS(`(document.querySelector('.continue-card .cc-star').click(), true)`);
    await rafWait(q, 220);
    const fav2 = await q.evalJS(`({ pressed: document.querySelector('.continue-card .cc-star')?.getAttribute('aria-pressed'), reader: !!document.querySelector('.reader.is-active'), favs: JSON.parse(localStorage.getItem('quire.favorites.v1') || '[]') })`);
    add(rec, "favorite-independent-does-not-open", fav0.pressed === "true" && !fav0.reader && fav0.favs.length === 1 && !fav2.reader && fav2.pressed === "false" && fav2.favs.length === 0, { fav0, fav2 });
    // click preview / open / meta
    const clickResults = {};
    for (const sel of [".continue-card .cc-preview", ".continue-card .cc-open", ".continue-card .cc-meta-btn"]) {
      await q.click(sel);
      const opened = await q.waitFor(`!!document.querySelector('.reader.is-active')`, { timeout: 8000, label: "open " + sel }).then(() => true).catch(() => false);
      await rafWait(q, 300);
      const name = opened ? await q.evalJS(`document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim() || null`) : null;
      clickResults[sel] = { opened, name };
      if (opened) await goHome(q);
      else break;
    }
    add(rec, "preview-filename-progress-all-open-by-click", Object.values(clickResults).length === 3 && Object.values(clickResults).every((x) => x.opened && x.name === "图的遍历.md"), clickResults);
    // keyboard Enter on each control
    const enterResults = {};
    for (const sel of [".continue-card .cc-preview", ".continue-card .cc-open", ".continue-card .cc-meta-btn"]) {
      await q.evalJS(`(document.querySelector(${JSON.stringify(sel)})?.focus(), document.activeElement?.className || null)`);
      await pressKey(q, "Enter", "Enter", 13);
      const opened = await q.waitFor(`!!document.querySelector('.reader.is-active')`, { timeout: 8000, label: "enter " + sel }).then(() => true).catch(() => false);
      await rafWait(q, 300);
      enterResults[sel] = { opened, name: opened ? await q.evalJS(`document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name')?.textContent.trim() || null`) : null };
      if (opened) await goHome(q);
      else break;
    }
    add(rec, "preview-filename-progress-all-open-by-enter", Object.values(enterResults).length === 3 && Object.values(enterResults).every((x) => x.opened && x.name === "图的遍历.md"), enterResults);
    // Tab sequence from preview
    await q.evalJS(`(document.querySelector('.continue-card .cc-preview')?.focus(), true)`);
    const seq = [];
    for (let i = 0; i < 4; i++) {
      await pressKey(q, "Tab", "Tab", 9);
      await rafWait(q, 60);
      seq.push(await q.evalJS(`(() => { const a = document.activeElement; return a ? (a.className || a.tagName) + '|' + (a.getAttribute?.('aria-label') || '') : null; })()`));
    }
    add(rec, "tab-focus-order-explicit", seq.length === 4 && /cc-open/.test(seq[0]) && /cc-meta-btn/.test(seq[1]) && /cc-star/.test(seq[2]) && (/cc-preview/.test(seq[3]) || /cc-open/.test(seq[3])), seq);
    rec.data.click = clickResults; rec.data.enter = enterResults; rec.data.tabSeq = seq;
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 5: reader layout & typography ================= */
async function caseReaderLayout() {
  const rec = { name: "reader-layout-typography", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, profile: profileUnder("b2-reader"), files: [fixtureFiles.md], tag: "b2-reader" });
    await q.waitFor(`!!document.querySelector('.reader.is-active .prose') && document.querySelectorAll('.reader.is-active .side-outline').length >= 7`, { timeout: 20000 });
    await q.metrics(1320, 860, 1);
    await rafWait(q, 500);
    const measure = () => ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const B = (sel, root = r) => { const e = root.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); const st = getComputedStyle(e); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), fs: st.fontSize, lh: st.lineHeight, color: st.color, box: st.boxSizing, bg: st.backgroundColor, bf: st.backdropFilter || st.webkitBackdropFilter, display: st.display, weight: st.fontWeight }; };
      const prose = r.querySelector('.prose'); const pb = prose?.getBoundingClientRect();
      const probe = document.createElement('span'); probe.style.color = 'var(--accent)'; document.body.appendChild(probe); const accent = getComputedStyle(probe).color; probe.remove();
      const tf = document.createElement('span'); tf.style.color = 'var(--text)'; document.body.appendChild(tf); const textColor = getComputedStyle(tf).color; tf.remove();
      const side = r.querySelector('.sidebar.reader-side');
      const outline = [...r.querySelectorAll('.side-outline')].slice(0, 4).map((e) => { const st = getComputedStyle(e); const b = e.getBoundingClientRect(); return { x: +b.x.toFixed(1), w: +b.width.toFixed(1), bg: st.backgroundColor, bf: st.backdropFilter || st.webkitBackdropFilter }; });
      const lake = r.querySelector('.sidebar-lake');
      const lakeImgs = lake ? [...lake.querySelectorAll('img')].filter((im) => getComputedStyle(im).display !== 'none') : [];
      const lakeImg = lakeImgs[0] || null;
      const heads = [...r.querySelectorAll('.prose h1, .prose h2, .prose h3')];
      return {
        vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
        sidebar: B('.sidebar.reader-side'), docbar: B('.docbar'), content: B('.reader-main.content'),
        prose: { ...B('.prose'), clientW: r.querySelector('.reader-main.content')?.clientWidth, contentLeft: pb?.left, contentRight: pb?.right },
        h1: B('.prose h1'), p: B('.prose p'), table: B('.prose table'), h2: B('.prose h2'), h3: B('.prose h3'),
        hnum: B('.prose .h-num'), accent, textColor,
        h2Text: r.querySelector('.prose h2')?.innerText.replace(/\s+/g, ' ').trim() || '', hnumText: r.querySelector('.prose .h-num')?.textContent || '',
        hnumCount: r.querySelectorAll('.prose .h-num').length, headingCount: heads.length,
        firstHeadingZs: heads.slice(0, 4).map((h) => ({ tag: h.tagName, fs: getComputedStyle(h).fontSize, weight: getComputedStyle(h).fontWeight })),
        outline, lakeVisible: !!(lake && lake.getBoundingClientRect().height > 100 && lakeImg && getComputedStyle(lakeImg).display !== 'none'), lakeImgClass: lakeImg?.className || null, lakeImgSrc: (lakeImg?.getAttribute('src') || '').slice(0, 40), lakeRect: B('.sidebar-lake'),
      };
    });
    await ensureReaderTheme(q, "light");
    const light = await measure();
    await q.screenshot(path.join(shots, "03-reader-light-1320x860.png"));
    await ensureReaderTheme(q, "dark");
    const dark = await measure();
    await q.screenshot(path.join(shots, "04-reader-dark-1320x860.png"));
    rec.data.light = light; rec.data.dark = dark;
    const checkLayout = (m) => m.sidebar?.w === 292 && Math.abs(m.docbar.y - 52) <= 0.5 && Math.abs(m.docbar.h - 50) <= 0.5 && Math.abs(m.content.y - 102) <= 0.5;
    add(rec, "sidebar-292-and-topbars-52-plus-50", checkLayout(light) && checkLayout(dark), { light: { side: light.sidebar, docbar: light.docbar, content: light.content }, dark: { side: dark.sidebar, docbar: dark.docbar, content: dark.content } });
    const checkProse = (m) => m.prose && m.prose.box === "content-box" && Math.abs(m.prose.w - 828) <= 2 && Math.abs(m.prose.x - 380) <= 8 && ["h1", "p", "h2", "h3"].every((k) => m[k] && Math.abs(m[k].x - m.prose.x) <= 1);
    add(rec, "prose-column-828-x≈380-title-body-left-aligned", checkProse(light) && checkProse(dark), { light: { prose: light.prose, h1: light.h1, p: light.p, h2: light.h2, h3: light.h3 }, darkX: dark.prose?.x });
    const checkType = (m) => Math.abs(parseFloat(m.p.fs) - 18) < 0.1 && Math.abs(parseFloat(m.p.lh) / parseFloat(m.p.fs) - 1.8) < 0.03 && parseFloat(m.h1.fs) > parseFloat(m.h2.fs) && parseFloat(m.h2.fs) > parseFloat(m.h3.fs) && parseFloat(m.h3.fs) > parseFloat(m.p.fs) && m.hnum?.color === m.accent && m.hnum.color !== m.textColor && /\d/.test(m.hnumText) && m.h2Text.startsWith(m.hnumText);
    add(rec, "type-18px-1.8x-hierarchy-and-only-number-accent", checkType(light) && checkType(dark), { light: { p: light.p, h1: light.h1, h2: light.h2, h3: light.h3, hnum: light.hnum, accent: light.accent, textColor: light.textColor, hnumText: light.hnumText, h2Text: light.h2Text, firstHeadingZs: light.firstHeadingZs }, darkAccent: dark.hnum?.color });
    add(rec, "table-left-edge-aligned-to-column", !!light.table && Math.abs(light.table.x - light.prose.x) <= 1 && Math.abs(light.table.w - 828) <= 2, light.table);
    // media fixture: image + table + long content (scrollbar present)
    openViaFile(q, fixtureFiles.layout);
    await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.includes('layout-media'); })()`, { timeout: 15000 });
    await rafWait(q, 800);
    const media = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const p = r.querySelector('.prose'); const pb = p.getBoundingClientRect();
      const img = p.querySelector('img'); const tb = p.querySelector('table'); const h1 = p.querySelector('h1');
      const R = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: +b.x.toFixed(1), w: +b.width.toFixed(1), y: +b.y.toFixed(1), complete: e.complete === true ? true : undefined, nw: e.naturalWidth ?? undefined }; };
      return { prose: R(p), h1: R(h1), img: R(img), table: R(tb), box: getComputedStyle(p).boxSizing, fs: getComputedStyle(p).fontSize, lh: getComputedStyle(p).lineHeight, mediaCount: p.querySelectorAll('img, table').length };
    });
    add(rec, "image-and-table-left-edges-match-prose-column", !!media.img && !!media.table && Math.abs(media.img.x - media.prose.x) <= 1 && Math.abs(media.table.x - media.prose.x) <= 1 && Math.abs(media.h1.x - media.prose.x) <= 1 && Math.abs(media.prose.w - 828) <= 2 && Math.abs(media.prose.x - 380) <= 8, media);
    rec.data.media = media;
    // lake & outline scrim in dark
    await ensureReaderTheme(q, "dark");
    const scrim = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const out = r.querySelector('.side-body');
      return { theme: document.documentElement.dataset.theme, items: [...r.querySelectorAll('.side-outline')].slice(0, 2).map((e) => { const st = getComputedStyle(e); return { bg: st.backgroundColor, bf: st.backdropFilter || st.webkitBackdropFilter, color: st.color }; }) };
    });
    const nightSvg = fs.readFileSync(path.join("src", "assets", "lake-night.svg"), "utf8");
    const scrimTheme = await q.evalJS(`document.documentElement.dataset.theme`);
    add(rec, "dark-lake-and-outline-local-scrim", light.theme === "light" && dark.theme === "dark" && scrim.theme === "dark" && dark.lakeVisible && /night-backlight/.test(nightSvg) && /night-lake/.test(nightSvg) && /night-glow/.test(nightSvg) && /night-mist/.test(nightSvg) && scrim.items.some((x) => /rgba|color\(/.test(x.bg) && x.bg !== "rgba(0, 0, 0, 0)") && scrim.items.some((x) => /blur/.test(x.bf)), { themes: { light: light.theme, dark: dark.theme, scrim: scrim.theme, now: scrimTheme }, darkLake: dark.lakeVisible, darkLakeRect: dark.lakeRect, outline: scrim.items, nightSvgLayers: { lake: /night-lake/.test(nightSvg), backlight: /night-backlight/.test(nightSvg), glow: /night-glow/.test(nightSvg), mist: /night-mist/.test(nightSvg) } });
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 6: theme roundtrip + func regression ================= */
async function caseRoundtripAndFuncs() {
  const rec = { name: "theme-roundtrip-and-funcs", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, profile: profileUnder("b2-round"), files: [fixtureFiles.md], tag: "b2-round" });
    await q.waitFor(`!!document.querySelector('.reader.is-active .prose') && document.querySelectorAll('.reader.is-active .side-outline').length >= 7`, { timeout: 20000 });
    await q.metrics(1320, 860, 1);
    await rafWait(q, 500);
    const rects = () => ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const sel = [".sidebar.reader-side", ".docbar", ".reader-main.content", ".aa-toggle", "[data-testid=bookmark-toggle]", ".side-outline", ".prose h1", ".side-brand"];
      const out = {};
      for (const s of sel) { const e = r.querySelector(s); if (!e) { out[s] = null; continue; } const b = e.getBoundingClientRect(); out[s] = { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) }; }
      return { theme: document.documentElement.dataset.theme, out };
    });
    const base = await rects();
    const states = [base];
    for (let i = 0; i < 20; i++) { await clickReaderTheme(q); states.push(await rects()); }
    let maxDisp = 0; const bad = [];
    for (const s of states) {
      if (s.theme !== states[0].theme && s.theme !== "dark") bad.push("unknown-theme:" + s.theme);
      for (const k of Object.keys(base.out)) {
        const a = base.out[k], b = s.out[k];
        if (!a || !b) { if (a !== b) bad.push("missing:" + k); continue; }
        const d = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h));
        if (d > maxDisp) maxDisp = d;
        if (d > 1.01) bad.push(`${k}:${d.toFixed(2)}@${s.theme}`);
      }
    }
    const themesSeq = states.map((s) => s.theme);
    const alternated = themesSeq.every((t, i) => t === (i % 2 === 0 ? themesSeq[0] : (themesSeq[0] === "light" ? "dark" : "light")));
    add(rec, "theme-roundtrip-10-controls-displacement<=1px", alternated && states.length === 21 && maxDisp <= 1.01 && bad.length === 0, { rounds: 10, states: states.length, themesSeq, maxDisp, bad: bad.slice(0, 10) });
    rec.data.round = { maxDisp, themesSeq, base: base.out };
    // ensure light for subsequent find checks
    if ((await q.evalJS(`document.documentElement.dataset.theme`)) !== "light") await clickReaderTheme(q);

    // MD find: focus, selection, sequence
    await q.click(".reader.is-active [data-testid=find-toggle]");
    await rafWait(q, 300);
    const openFocus = await q.evalJS(`(() => { const el = document.querySelector('.reader.is-active .find-input'); return { focused: document.activeElement === el, activeClass: document.activeElement?.className || null, selStart: el?.selectionStart ?? null, selEnd: el?.selectionEnd ?? null, valueLen: el?.value?.length ?? 0 }; })()`);
    await q.click(".reader.is-active .find-input");
    await q.evalJS(`(() => { const el = document.querySelector('.reader.is-active .find-input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, '湖边'); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
    await rafWait(q, 350);
    const f1 = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const marks = [...r.querySelectorAll('.prose mark.find-hit')];
      const cur = r.querySelector('.prose mark.find-hit.current');
      const sel = window.getSelection();
      return { count: marks.length, currentIndex: cur ? marks.indexOf(cur) : -1, countText: r.querySelector('.find-count')?.textContent.trim() || '', currentText: cur?.textContent || null, activeTag: document.activeElement?.tagName, activeClass: document.activeElement?.className || null, selText: sel ? sel.toString() : '' };
    });
    // click next match
    const nextBtn = await q.evalJS(`(() => { const b = document.querySelector('.reader.is-active .find-bar [aria-label*=下一], .reader.is-active .find-bar [title*=下一]'); if (b) { b.click(); return b.getAttribute('aria-label') || b.title; } return null; })()`);
    await rafWait(q, 300);
    const f2 = await ev(q, () => {
      const r = document.querySelector('.reader.is-active'); const marks = [...r.querySelectorAll('.prose mark.find-hit')]; const cur = r.querySelector('.prose mark.find-hit.current');
      return { currentIndex: cur ? marks.indexOf(cur) : -1, countText: r.querySelector('.find-count')?.textContent.trim() || '', currentText: cur?.textContent || null };
    });
    const focusOk = openFocus.focused === true || /find-input/.test(String(openFocus.activeClass));
    add(rec, "md-find-focus-marks-sequence-feedback", focusOk && f1.count > 0 && f1.currentIndex >= 0 && /\d+\s*\/\s*\d+/.test(f1.countText) && !!nextBtn && (f2.currentIndex !== f1.currentIndex || f1.count === 1) && f2.countText !== "",
      { openFocus, f1, nextBtn, f2 });
    rec.data.find = { openFocus, f1, nextBtn, f2 };
    await pressKey(q, "Escape", "Escape", 27);
    await rafWait(q, 220);

    // Home search after roundtrip
    await goHome(q);
    // open appendix first so home has both files for search check
    openViaFile(q, fixtureFiles.appendix);
    await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === 'appendix.pdf'; })()`, { timeout: 20000 });
    await rafWait(q, 700);
    await goHome(q);
    try { await q.waitFor(`document.querySelectorAll('.continue-card').length >= 2`, { timeout: 8000, label: "home recent settle" }); } catch {}
    await rafWait(q, 350);
    const search = await ev(q, () => {
      const el = document.querySelector('.home-search-input');
      if (!el) return { ok: false };
      const before = { cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'appendix'); el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, before };
    });
    await rafWait(q, 350);
    const searchRes = await ev(q, () => ({ q: document.querySelector('.home-search-input')?.value || '', cards: document.querySelectorAll('.continue-card').length, rows: [...document.querySelectorAll('.recent-row .recent-name')].map((e) => e.textContent.trim()), all: [...document.querySelectorAll('.continue-card .cc-name, .recent-row .recent-name')].map((e) => e.textContent.trim()) }));
    await q.evalJS(`(() => { const el = document.querySelector('.home-search-input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await rafWait(q, 250);
    const searchClear = await q.evalJS(`({ q: document.querySelector('.home-search-input')?.value || '', cards: document.querySelectorAll('.continue-card').length, rows: document.querySelectorAll('.recent-row').length })`);
    add(rec, "home-search-query-and-clear", search.ok && search.before.cards >= 2 && searchRes.q === "appendix" && searchRes.cards === 0 && searchRes.all.length === 1 && searchRes.all[0] === "appendix.pdf" && searchClear.q === "" && searchClear.cards === search.before.cards && searchClear.rows === search.before.rows, { before: search.before, searchRes, searchClear });

    // PDF appendix already open: return to reader via the search-cleared home card, then jump last page
    await q.evalJS(`(() => { const cards = [...document.querySelectorAll('.continue-card')]; const c = cards.find((x) => /appendix\\.pdf/.test(x.innerText || '')); (c?.querySelector('.cc-preview') || c)?.click(); return !!c; })()`);
    await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === 'appendix.pdf'; })()`, { timeout: 15000, label: "appendix reader from home card" });
    await rafWait(q, 350);
    await q.evalJS(`(() => { const el = document.querySelector('.reader.is-active .page-input'); el.focus(); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, '5'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await pressKey(q, "Enter", "Enter", 13);
    await rafWait(q, 500);
    try { await q.waitFor(`(() => { const s=[...document.querySelectorAll('.reader.is-active .pdf-sheet')][4]; const i=s && s.querySelector('img:not(.pdf-stale)'); return !!(i && i.complete && i.naturalWidth>0); })()`, 8000, "last page bitmap"); } catch {}
    await rafWait(q, 150);
    const last = await ev(q, () => {
      const r = document.querySelector('.reader.is-active'); const c = r.querySelector('.reader-main.content'); const cr = c.getBoundingClientRect();
      const sheets = [...r.querySelectorAll('.pdf-sheet')];
      const rows = sheets.map((s, idx) => { const b = s.getBoundingClientRect(); const img = s.querySelector('img:not(.pdf-stale)'); const iw = Math.max(0, Math.min(b.right, cr.right) - Math.max(b.left, cr.left)); const ih = Math.max(0, Math.min(b.bottom, cr.bottom) - Math.max(b.top, cr.top)); return { page: idx + 1, vis: (iw * ih) / Math.max(1, b.width * b.height), img: !!(img && img.complete && img.naturalWidth > 0), stale: !!s.querySelector('img.pdf-stale') }; });
      return { crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\s+/g, ' ').trim(), visible: rows.filter((x) => x.vis > 0.01).sort((a, b) => b.vis - a.vis), top: rows.filter((x) => x.vis > 0.01).sort((a, b) => b.vis - a.vis)[0], active: r.querySelector('.side-page.active')?.textContent.trim() || null };
    });
    add(rec, "pdf-last-page-5-of-5-decoded-visible", /第 5 \/ 5/.test(last.crumb) && last.top?.page === 5 && last.top?.img && !last.top?.stale && last.top?.vis >= 0.9, last);
    // xlsx second worksheet
    openViaFile(q, fixtureFiles.xlsx);
    await q.waitFor(`(() => { const a = document.querySelector('.reader.is-active .tb-tab.active .tb-tab-name'); return a && a.textContent.trim() === 'club.xlsx'; })()`, { timeout: 20000 });
    await rafWait(q, 1600);
    const xl = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const strip = r.querySelector('.xlsx-tab-strip');
      const btns = strip ? [...strip.querySelectorAll('button')] : [];
      const canvas = r.querySelector('.office-host canvas');
      const snap = () => { try { const c = document.createElement('canvas'); c.width = 64; c.height = 32; const ctx = c.getContext('2d'); ctx.drawImage(canvas, 0, 0, 64, 32); return c.toDataURL(); } catch (e) { return "ERR:" + String(e).slice(0, 60); } };
      const before = canvas ? snap() : null;
      const labels = btns.map((b) => (b.textContent || '').trim());
      if (btns[1]) btns[1].click();
      return { labels, count: btns.length, before };
    });
    await rafWait(q, 800);
    const xl2 = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const strip = r.querySelector('.xlsx-tab-strip');
      const btns = strip ? [...strip.querySelectorAll('button')] : [];
      const canvas = r.querySelector('.office-host canvas');
      let after = null; try { const c = document.createElement('canvas'); c.width = 64; c.height = 32; const ctx = c.getContext('2d'); ctx.drawImage(canvas, 0, 0, 64, 32); after = c.toDataURL(); } catch (e) { after = "ERR:" + String(e).slice(0, 60); }
      return { labels: btns.map((b) => (b.textContent || '').trim()), activeTexts: btns.map((b) => ({ t: (b.textContent || '').trim(), cls: b.className, sel: b.getAttribute('aria-selected') })), after };
    });
    add(rec, "xlsx-second-worksheet-switch-renders-different-content", xl.count >= 2 && xl2.after && xl.before && xl2.after !== xl.before && xl2.after !== "ERR:", { count: xl.count, labels: xl.labels, afterButtons: xl2.activeTexts, changed: xl2.after !== xl.before });

    // error card: broken.pdf
    openViaFile(q, path.join(S, "broken.pdf"));
    const errOk = await q.waitFor(`!!document.querySelector('[data-testid=recovery-card]')`, { timeout: 15000, label: "recovery card" }).then(() => true).catch(() => false);
    const err = await ev(q, () => {
      const r = document.querySelector('.reader.is-active') || document.querySelector('.reader');
      const card = document.querySelector('[data-testid=recovery-card]');
      return { found: !!card, text: (card?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200), hasBtn: !!card?.querySelector('button'), activeReader: !!document.querySelector('.reader.is-active .prose, .reader.is-active .pdf-stack, .reader.is-active .office-view') };
    });
    add(rec, "broken-pdf-error-recovery-card", errOk && err.found && err.text.length > 4 && err.hasBtn, err);
    rec.data.lastPdf = last; rec.data.xlsx = { before: xl, after: xl2 }; rec.data.error = err;
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

/* ================= Case 7: long outline screenshots ================= */
async function caseLongOutlineShots() {
  const rec = { name: "long-outline-shots", ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, profile: profileUnder("b2-long"), files: [fixtureFiles.longMd], tag: "b2-long" });
    await q.waitFor(`!!document.querySelector('.reader.is-active .prose')`, { timeout: 20000 });
    await q.metrics(1320, 860, 1);
    await rafWait(q, 500);
    const scrolled = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const body = r.querySelector('.side-body');
      const items = [...r.querySelectorAll('.side-outline')];
      if (body) body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) * 0.45);
      const mid = items[Math.floor(items.length / 2)];
      const b = mid?.getBoundingClientRect(); const bb = body?.getBoundingClientRect();
      return { outlineCount: items.length, bodyScrollTop: body?.scrollTop || 0, bodyScrollHeight: body?.scrollHeight || 0, bodyClientHeight: body?.clientHeight || 0, midVisible: !!(b && bb && b.top >= bb.top && b.bottom <= bb.bottom), overflows: !!body && body.scrollHeight > body.clientHeight + 50 };
    });
    await rafWait(q, 350);
    await ensureReaderTheme(q, "light");
    await q.evalJS(`(() => { const body = document.querySelector('.reader.is-active .side-body'); if (body) body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) * 0.45); return true; })()`);
    await rafWait(q, 350);
    const st = await ev(q, () => {
      const r = document.querySelector('.reader.is-active');
      const body = r.querySelector('.side-body');
      const items = [...r.querySelectorAll('.side-outline')];
      const vis = items.filter((e) => { const b = e.getBoundingClientRect(); const bb = body?.getBoundingClientRect(); return b.bottom > bb.top && b.top < bb.bottom; }).slice(0, 3);
      return { count: items.length, visibleSample: vis.map((e) => { const s = getComputedStyle(e); return { text: e.textContent.trim().slice(0, 20), bg: s.backgroundColor, bf: s.backdropFilter || s.webkitBackdropFilter, color: s.color }; }) };
    });
    await q.screenshot(path.join(shots, "07-long-outline-light-1320x860.png"));
    await ensureReaderTheme(q, "dark");
    await q.evalJS(`(() => { const body = document.querySelector('.reader.is-active .side-body'); if (body) body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) * 0.45); return true; })()`);
    await rafWait(q, 350);
    await q.screenshot(path.join(shots, "08-long-outline-dark-1320x860.png"));
    rec.data = { scrolled, st };
    add(rec, "long-outline-scrolls-with-local-scrim", st.count >= 30 && scrolled.overflows && scrolled.bodyScrollTop > 0 && st.visibleSample.every((x) => /rgba|color\(/.test(x.bg) && x.bg !== "rgba(0, 0, 0, 0)" && /blur/.test(x.bf)), { st, scrolled });
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) { rec.error = String(e?.stack || e); }
  finally { try { if (q) await q.close(); } catch {} }
  result.cases[rec.name] = rec;
  log(rec.ok ? "PASS" : "FAIL", rec.name, rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" "), rec.error || "");
}

await caseHomeColumns();
await caseHomeRealPreview();
await caseColdStart();
await caseHomeClickFocus();
await caseReaderLayout();
await caseRoundtripAndFuncs();
await caseLongOutlineShots();

result.finishedAt = new Date().toISOString();
const summary = { tag, exe, cases: Object.fromEntries(Object.entries(result.cases).map(([k, v]) => [k, { ok: v.checks.every((c) => c.ok), checks: v.checks.map((c) => ({ id: c.id, ok: c.ok })), error: v.error || null }])) };
result.summary = summary;
writeJson(path.join(outDir, `batch2-${tag}.json`), result);
log("SUMMARY " + JSON.stringify(Object.fromEntries(Object.entries(result.cases).map(([k, v]) => [k, v.checks.every((c) => c.ok)]))));
process.exit(0);