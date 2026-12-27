// Batch-1 targeted checks (PDF zoom anchor, last-page/fit progress, PDF bookmarks, MD duplicate headings).
// Explicit --exe / --out; every instance uses an isolated profile under --out.
// Usage: node verification/daynight-v2/scripts/check-batch1.mjs --exe <quire.exe> --out <dir> --tag old|new
import fs from "node:fs";
import path from "node:path";
import { launchQuire, parseArgs, samplesDir, benchPdf, writeJson, sleep, ensureDirs } from "./harness.mjs";

const args = parseArgs();
const exe = path.resolve(args.exe || path.join("builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.out || path.join("verification", "daynight-v2", "evidence", "batch1"));
const tag = args.tag || "run";
ensureDirs(outDir);
const result = { tag, exe, startedAt: new Date().toISOString(), cases: {} };

const evalObj = async (q, fn, ...a) => {
  const s = await q.evalJS(`JSON.stringify((${String(fn)})(...${JSON.stringify(a)}))`);
  return JSON.parse(s);
};
const rafWait = (q, ms = 260) => q.evalJS(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${ms}))))`);
async function waitSheetDecoded(q, pageIndex, timeout = 6000) {
  const t0 = Date.now();
  try {
    await q.waitFor(`(() => { const s = [...document.querySelectorAll('.reader.is-active .pdf-sheet')][${pageIndex}]; const i = s && s.querySelector('img:not(.pdf-stale)'); return !!(i && i.complete && i.naturalWidth > 0); })()`, { timeout, interval: 100, label: `sheet ${pageIndex + 1} decoded non-stale` });
    return { ok: true, waitedMs: Date.now() - t0 };
  } catch {
    return { ok: false, waitedMs: Date.now() - t0 };
  }
}

async function openFresh(files, name, fn) {
  const rec = { name, ok: false, checks: [], data: {} };
  let q = null;
  try {
    q = await launchQuire({ exe, outDir, files, tag: `b1-${name}` });
    await q.waitFor(`!!document.querySelector('.reader.is-active')`, { timeout: 20000, label: `${name} reader` });
    await q.metrics(1320, 860, 1);
    rec.data.profile = q.profile;
    await fn(q, rec);
    rec.ok = rec.checks.every((c) => c.ok);
  } catch (e) {
    rec.error = String(e && e.stack ? e.stack : e);
    rec.ok = false;
  } finally {
    try { if (q) await q.close(); } catch { /* ignore */ }
  }
  result.cases[name] = rec;
  console.log(`${rec.ok ? "PASS" : "FAIL"} ${name} ${rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.id}`).join(" ")}${rec.error ? " ERR=" + rec.error.split("\n")[0] : ""}`);
  return rec;
}
const add = (rec, id, ok, detail) => {
  rec.checks.push({ id, ok: !!ok, detail });
};

async function waitPdfReady(q, total) {
  await q.waitFor(`document.querySelectorAll('.reader.is-active .pdf-page').length === ${total}`, { timeout: 25000, label: `pdf pages ${total}` });
  await q.waitFor(`(() => { const i = document.querySelector('.reader.is-active .pdf-page[data-page="0"] img'); return !!(i && i.complete && i.naturalWidth > 0); })()`, { timeout: 25000, label: "page1 decoded" });
  await rafWait(q, 350);
}
async function jumpPage(q, n) {
  await q.evalJS(`(() => { const el = document.querySelector('.reader.is-active .page-input'); if (!el) return false; el.focus(); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(String(n))}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await q.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await q.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await rafWait(q, 320);
}
async function clickText(q, rootSel, text) {
  const r = await q.evalJS(`(() => { const root = document.querySelector(${JSON.stringify(rootSel)}); if (!root) return 'NO_ROOT'; const els = [...root.querySelectorAll('button')].filter(e => e.offsetParent !== null && (e.textContent || '').trim() === ${JSON.stringify(text)}); if (!els.length) return 'NOT_FOUND'; els[0].click(); return true; })()`);
  if (r !== true) throw new Error(`clickText(${rootSel},${text}) -> ${r}`);
  await rafWait(q, 360);
}
async function pdfState(q, label) {
  return evalObj(q, (label) => {
    const r = document.querySelector('.reader.is-active');
    const content = r.querySelector('.reader-main.content');
    const cr = content.getBoundingClientRect();
    const sheets = [...r.querySelectorAll('.pdf-sheet')].map((s, idx) => {
      const b = s.getBoundingClientRect();
      const img = s.querySelector('img:not(.pdf-stale)');
      const vis = Math.max(0, Math.min(b.bottom, cr.bottom) - Math.max(b.top, cr.top)) * Math.max(0, Math.min(b.right, cr.right) - Math.max(b.left, cr.left));
      const area = Math.max(1, b.width * b.height);
      const imgComplete = !!(img && img.complete && img.naturalWidth > 0);
      const stale = !!s.querySelector('img.pdf-stale');
      const parentPage = s.closest('.pdf-page')?.dataset.page;
      const pageNo = s.dataset.sheetPage != null ? Number(s.dataset.sheetPage) : parentPage != null ? Number(parentPage) : idx;
      return { page: pageNo, top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height, vis: vis / area, img: imgComplete, stale, src: img?.getAttribute('src')?.slice(0, 18) || null };
    });
    const visible = sheets.filter((s) => s.vis > 0.01).sort((a, b) => b.vis - a.vis);
    const activeSide = r.querySelector('.side-page.active');
    const sb = r.querySelector('.side-body');
    let activeVisible = null;
    if (activeSide && sb) {
      const ab = activeSide.getBoundingClientRect(), bb = sb.getBoundingClientRect();
      activeVisible = ab.top >= bb.top - 0.5 && ab.bottom <= bb.bottom + 0.5;
    }
    return {
      label,
      fitActive: r.querySelector('.pdf-tools .seg.is-active, .pdf-tools .seg[aria-pressed="true"]')?.textContent.trim() || [...r.querySelectorAll('.pdf-tools .seg')].filter((e) => e.className.includes('active')).map((e) => e.textContent.trim()).join(",") || null,
      segs: [...r.querySelectorAll('.pdf-tools .seg')].map((e) => ({ t: e.textContent.trim(), cls: e.className })),
      zoom: r.querySelector('.zoom-pct')?.textContent.trim() || null,
      sideActive: activeSide?.textContent.trim() || null,
      crumb: (r.querySelector('.doc-crumb')?.innerText || "").replace(/\s+/g, " ").trim(),
      input: r.querySelector('.page-input')?.value ?? null,
      inputFocused: document.activeElement === r.querySelector('.page-input'),
      activeSideVisible: activeVisible,
      scrollTop: content.scrollTop, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight,
      contentRect: { top: cr.top, bottom: cr.bottom, left: cr.left, right: cr.right, w: cr.width, h: cr.height },
      visible: visible.slice(0, 4).map((s) => ({ page: s.page + 1, vis: +s.vis.toFixed(3), img: s.img, stale: s.stale })),
      topVisible: visible[0] ? { page: visible[0].page + 1, ...visible[0] } : null,
      sheetsByPage: Object.fromEntries(sheets.filter((s) => s.vis > 0.01 || (visible[0] && Math.abs(s.page - visible[0].page) <= 1)).map((s) => [s.page + 1, { top: +s.top.toFixed(1), bottom: +s.bottom.toFixed(1), left: +s.left.toFixed(1), right: +s.right.toFixed(1), w: +s.w.toFixed(1), h: +s.h.toFixed(1), vis: +s.vis.toFixed(3), img: s.img, stale: s.stale }])),
      contentScroll: { top: cr.top, bottom: cr.bottom, left: cr.left, right: cr.right },
    };
  }, label);
}
function fourSides(st, pageNo) {
  const sh = st.sheetsByPage[pageNo];
  const c = st.contentScroll;
  if (!sh) return { ok: false, why: "no sheet" };
  const ok = sh.top >= c.top - 0.6 && sh.bottom <= c.bottom + 0.6 && sh.left >= c.left - 0.6 && sh.right <= c.right + 0.6 && sh.img && !sh.stale;
  return { ok, sh, c };
}

/* ---------------- Case 1: PDF zoom keeps page 100 ---------------- */
await openFresh([benchPdf], "pdf-zoom-100", async (q, rec) => {
  await waitPdfReady(q, 200);
  await jumpPage(q, 100);
  await q.waitFor(`(() => { const r = document.querySelector('.reader.is-active'); return r.querySelector('.side-page.active')?.textContent.trim() === '100' && !!r.querySelector('.pdf-sheet[data-sheet-page="99"] img:not(.pdf-stale)'); })()`, { timeout: 12000, label: "page100 ready" }).catch(() => {});
  await rafWait(q, 300);
  await waitSheetDecoded(q, 99, 8000);
  const before = await pdfState(q, "before");
  const steps = [before];
  const bitmapWaits = [];
  for (let i = 0; i < 5; i++) {
    const clicked = await q.evalJS(`(() => { const r = document.querySelector('.reader.is-active'); const b = r.querySelector('.pdf-tools button[aria-label="放大"], .pdf-tools [title="放大"]'); if (!b) return false; b.click(); return true; })()`);
    if (!clicked) throw new Error("zoom-in button not found");
    await rafWait(q, 160);
    let st = await pdfState(q, `zoom+${i + 1}`);
    let waited = { ok: true, waitedMs: 0 };
    const cur = st.visible.find((v) => v.page === 100);
    if (!(cur && cur.img && !cur.stale)) waited = await waitSheetDecoded(q, 99, 3500);
    if (waited.waitedMs > 0) { st = await pdfState(q, `zoom+${i + 1}`); }
    bitmapWaits.push(waited);
    steps.push(st);
  }
  rec.data.steps = steps;
  rec.data.bitmapWaits = bitmapWaits;
  add(rec, "zoom5-readout-changed", steps[5].zoom !== before.zoom, { before: before.zoom, after: steps[5].zoom });
  const all = steps.slice(1);
  const good = all.every((s) => s.sideActive === "100" && /第 100 \/ 200 页/.test(s.crumb) && String(s.input) === "100" && s.visible.some((v) => v.page === 100 && v.img && !v.stale && v.vis >= 0.25));
  add(rec, "zoom5-stays-page-100", good, all.map((s) => ({ zoom: s.zoom, side: s.sideActive, crumb: s.crumb, input: s.input, top: s.topVisible && { p: s.topVisible.page, vis: s.topVisible.vis, img: s.topVisible.img, stale: s.topVisible.stale } })));
  add(rec, "before-ctrlG-side-active-visible", before.activeSideVisible === true, { activeVisible: before.activeSideVisible, scrollTop: before.scrollTop });
  add(rec, "before-ctrlG-input-focus-kept", before.inputFocused === true, { focused: before.inputFocused });
  add(rec, "page100-bitmap-decoded-and-visible", !!before.sheetsByPage[100]?.img && before.sheetsByPage[100]?.vis > 0.3 && !before.sheetsByPage[100]?.stale, before.sheetsByPage[100]);
});

/* ---------------- Case 2: last page + fit sequence ---------------- */
for (const spec of [
  { file: "appendix.pdf", total: 5 },
  { file: "slides.pdf", total: 4 },
]) {
  await openFresh([path.join(samplesDir, spec.file)], `pdf-last-${spec.total}`, async (q, rec) => {
    await waitPdfReady(q, spec.total);
    await jumpPage(q, spec.total);
    await q.waitFor(`document.querySelector('.reader.is-active .side-page.active')?.textContent.trim() === ${JSON.stringify(String(spec.total))}`, { timeout: 10000, label: "last active" }).catch(() => {});
    await rafWait(q, 350);
    await waitSheetDecoded(q, spec.total - 1, 8000);
    await rafWait(q, 120);
    const seq = [];
    const snap = async (label) => { const s = await pdfState(q, label); seq.push(s); return s; };
    await snap("jump-last");
    const fitClick = async (text, label) => {
      await clickText(q, ".reader.is-active .pdf-tools", text);
      await waitSheetDecoded(q, spec.total - 1, 8000);
      await rafWait(q, 160);
      return snap(label);
    };
    await fitClick("整页", "fit-page-1");
    await fitClick("100%", "zoom-100");
    await fitClick("适宽", "fit-width");
    await fitClick("整页", "fit-page-2");
    // scroll to true bottom in last mode
    await q.evalJS(`(() => { const r = document.querySelector('.reader-main.content'); r.scrollTop = r.scrollHeight; return r.scrollTop; })()`);
    await rafWait(q, 420);
    const bottom = await snap("scroll-bottom");
    rec.data.seq = seq;
    add(rec, "last-jump-active", seq[0].sideActive === String(spec.total) && seq[0].visible.some((v) => v.page === spec.total && v.img), { side: seq[0].sideActive, vis: seq[0].visible });
    const targetOk = seq.map((s) => {
      const sh = s.sheetsByPage[spec.total];
      return { label: s.label, side: s.sideActive, crumb: s.crumb, zoom: s.zoom, pageVis: sh ? sh.vis : 0, img: sh?.img || false, stale: sh?.stale || false };
    });
    add(rec, "target-visible-decoded-all-steps", targetOk.every((t) => t.side === String(spec.total) && /第 \d+ \/ \d+ 页/.test(t.crumb) && t.crumb.includes(`第 ${spec.total} /`) && t.img && !t.stale && t.pageVis >= 0.2), targetOk);
    for (const label of ["fit-page-1", "fit-page-2"]) {
      const s = seq.find((x) => x.label === label);
      const fs = fourSides(s, spec.total);
      add(rec, `${label}-four-sides-visible`, fs.ok, fs);
    }
    add(rec, "bottom-is-total", bottom.sideActive === String(spec.total) && bottom.crumb.includes(`第 ${spec.total} / ${spec.total}`) && bottom.visible.some((v) => v.page === spec.total && v.img), { side: bottom.sideActive, crumb: bottom.crumb, vis: bottom.visible });
  });
}

/* ---------------- Case 3: PDF bookmark state & actions ---------------- */
await openFresh([path.join(samplesDir, "appendix.pdf")], "pdf-bookmarks", async (q, rec) => {
  await waitPdfReady(q, 5);
  const bmState = () => evalObj(q, () => {
    const r = document.querySelector('.reader.is-active');
    const b = r.querySelector('[data-testid=bookmark-toggle]');
    const stored = JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}');
    const all = Object.values(stored).flat();
    return {
      label: b?.getAttribute('aria-label') || null, pressed: b?.getAttribute('aria-pressed') || null, isOn: !!b?.classList.contains('is-on'),
      sideActive: r.querySelector('.side-page.active')?.textContent.trim() || null,
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\s+/g, ' ').trim(),
      bookmarks: all.map((x) => ({ title: x.title, anchor: x.anchor })),
    };
  });
  const toggle = async () => { await q.click(".reader.is-active [data-testid=bookmark-toggle]"); await rafWait(q, 300); };
  await jumpPage(q, 2);
  await q.waitFor(`document.querySelector('.reader.is-active .side-page.active')?.textContent.trim() === '2'`, { timeout: 8000, label: "page2" }).catch(() => {});
  await rafWait(q, 300);
  const p2a = await bmState();
  await toggle();
  const p2b = await bmState();
  await jumpPage(q, 4);
  await q.waitFor(`document.querySelector('.reader.is-active .side-page.active')?.textContent.trim() === '4'`, { timeout: 8000, label: "page4" }).catch(() => {});
  await rafWait(q, 350);
  const p4a = await bmState();
  await toggle();
  const p4b = await bmState();
  await toggle();
  const p4c = await bmState();
  await jumpPage(q, 2);
  await q.waitFor(`document.querySelector('.reader.is-active .side-page.active')?.textContent.trim() === '2'`, { timeout: 8000, label: "page2 back" }).catch(() => {});
  await rafWait(q, 350);
  const p2c = await bmState();
  rec.data = { p2a, p2b, p4a, p4b, p4c, p2c };
  add(rec, "p2-add", p2b.label === "移除书签" && p2b.pressed === "true" && p2b.bookmarks.length === 1 && p2b.bookmarks[0].anchor.page === 1, p2b);
  add(rec, "p4-unmarked-shows-add", p4a.label === "添加书签" && p4a.pressed === "false" && p4a.isOn === false, p4a);
  add(rec, "p4-click-adds-page4", p4b.bookmarks.some((b) => b.anchor.page === 3) && p4b.bookmarks.some((b) => b.anchor.page === 1) && p4b.label === "移除书签", p4b);
  add(rec, "p4-click-again-removes-page4", p4b.bookmarks.length === 2 && p4c.bookmarks.length === 1 && p4c.bookmarks[0].anchor.page === 1 && p4c.label === "添加书签", p4c);
  add(rec, "back-p2-still-marked", p2c.label === "移除书签" && p2c.pressed === "true" && p2c.isOn === true && p2c.bookmarks.some((b) => b.anchor.page === 1), p2c);
  add(rec, "same-page-different-point-unmarked", p4a.sideActive === "4" && p4a.bookmarks.filter((b) => b.anchor.page === 3).length === 0, { side: p4a.sideActive });
  // bookmark jump: jump to bookmarked page 2 and verify page visible decoded
  await q.click(".reader.is-active [data-testid=side-tab-bookmarks]");
  await rafWait(q, 260);
  const jumpRes = await q.evalJS(`(() => { const r = document.querySelector('.reader.is-active'); const item = [...r.querySelectorAll('.bookmark-item')].find(e => /第 2 页/.test(e.innerText)); if (!item) return 'NO_BOOKMARK'; item.querySelector('.bm-main').click(); return true; })()`);
  await rafWait(q, 420);
  const afterJump = await pdfState(q, "bookmark-jump");
  const bmAfter = await bmState();
  rec.data.bookmarkJump = { jumpRes, afterJump: { side: afterJump.sideActive, crumb: afterJump.crumb, vis: afterJump.visible }, pressed: bmAfter.pressed };
  add(rec, "bookmark-jump-page2-visible", jumpRes === true && afterJump.crumb.includes("第 2 / 5") && afterJump.visible.some((v) => v.page === 2 && v.img && v.vis > 0.25) && bmAfter.pressed === "true", { jumpRes, side: afterJump.sideActive, crumb: afterJump.crumb, vis: afterJump.visible, pressed: bmAfter.pressed });
});

/* ---------------- Case 4: Markdown duplicate headings + bookmarks + restart ---------------- */
await openFresh([path.join(samplesDir, "图的遍历.md")], "md-duplicate-headings", async (q, rec) => {
  await q.waitFor(`!!document.querySelector('.reader.is-active .prose') && document.querySelectorAll('.reader.is-active .side-outline').length >= 7`, { timeout: 20000, label: "md outline" });
  await rafWait(q, 500);
  let curQ = q;
  const mdState = (label) => evalObj(curQ, (label) => {
    const r = document.querySelector('.reader.is-active');
    const content = r.querySelector('.reader-main.content'); const cr = content.getBoundingClientRect();
    const act = r.querySelector('.side-outline.active');
    const all = [...r.querySelectorAll('.side-outline')];
    // 旧版目录项没有 data-heading-id：按目录顺序对应正文标题元素的 id（旧版标题 DOM 仍带 h-* id）。
    let ids = all.map((e) => e.dataset.headingId || null);
    if (ids.some((x) => !x)) {
      const heads = [...r.querySelectorAll('.prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6')];
      if (heads.length === all.length) ids = heads.map((h) => h.id || null);
    }
    const actIdx = all.indexOf(act);
    const id = act?.dataset.headingId || (actIdx >= 0 ? ids[actIdx] : null);
    const allItems = all.map((e, i) => ({ id: ids[i], text: e.textContent.trim() }));
    let rect = null;
    if (id) { const h = r.querySelector(`#${CSS.escape(id)}`); if (h) { const b = h.getBoundingClientRect(); rect = { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), inView: b.bottom > cr.top + 20 && b.top < cr.bottom - 30, relTop: +(b.top - cr.top).toFixed(1) }; } }
    const prog = JSON.parse(localStorage.getItem('quire.progress.v1') || '{}');
    const bm = JSON.parse(localStorage.getItem('quire.bookmarks.v1') || '{}');
    const pkey = Object.keys(prog).find((k) => k.includes('图的遍历'));
    return {
      label, activeId: id, activeText: act?.textContent.trim() || null,
      crumb: (r.querySelector('.doc-crumb')?.innerText || '').replace(/\s+/g, ' ').trim(),
      outline: allItems, headingsCount: allItems.filter((x) => x.text === '小结').length, headingRect: rect,
      scrollTop: content.scrollTop, maxScroll: content.scrollHeight - content.clientHeight,
      prog: pkey ? prog[pkey] : null,
      bookmarks: Object.values(bm).flat().map((b) => ({ id: b.id, title: b.title, anchor: b.anchor })),
      bmLabel: r.querySelector('[data-testid=bookmark-toggle]')?.getAttribute('aria-label') || null,
      bmPressed: r.querySelector('[data-testid=bookmark-toggle]')?.getAttribute('aria-pressed') || null,
    };
  }, label);
  const clickHeading = async (id) => {
    const ok = await q.evalJS(`(() => {
      const items = [...document.querySelectorAll('.reader.is-active .side-outline')];
      let el = items.find((e) => e.dataset.headingId === ${JSON.stringify(id)});
      if (!el) {
        const heads = [...document.querySelectorAll('.reader.is-active .prose h1, .reader.is-active .prose h2, .reader.is-active .prose h3, .reader.is-active .prose h4, .reader.is-active .prose h5, .reader.is-active .prose h6')];
        if (heads.length === items.length) { const i = heads.findIndex((h) => h.id === ${JSON.stringify(id)}); if (i >= 0) el = items[i]; }
      }
      if (!el) return false; el.click(); return true;
    })()`);
    await rafWait(q, 520); return ok;
  };
  const outline0 = await mdState("initial");
  const dup = outline0.outline.filter((x) => x.text === "小结");
  rec.data.dup = dup;
  add(rec, "two-xiaojie-exact", dup.length === 2 && dup.every((d) => d.id), { count: dup.length, items: dup });
  const idA = "h-小结", idB = "h-小结-1";
  const lastId = outline0.outline[outline0.outline.length - 1].id;
  const id02 = outline0.outline.find((x) => /^02/.test(x.text))?.id || null;
  const c1 = await clickHeading(idB);
  const sB = await mdState("click-second-xiaojie");
  add(rec, "second-xiaojie-pinned-active", c1 && sB.activeId === idB && /小结/.test(sB.crumb) && !!sB.headingRect?.inView && sB.activeId !== id02, { activeId: sB.activeId, crumb: sB.crumb, rect: sB.headingRect, scrollTop: sB.scrollTop, max: sB.maxScroll });
  await q.evalJS(`new Promise(r => setTimeout(r, 480))`);
  const sB2 = await mdState("after-500ms");
  add(rec, "second-xiaojie-active-after-settle", sB2.activeId === idB, { activeId: sB2.activeId, prog: sB2.prog });
  const c1b = await clickHeading(idB);
  const sB3 = await mdState("click-second-again");
  add(rec, "second-xiaojie-repeat-stays", c1b && sB3.activeId === idB, { activeId: sB3.activeId });
  const cA = await clickHeading(idA);
  const sA = await mdState("click-first-xiaojie");
  add(rec, "first-xiaojie-active", cA && sA.activeId === idA && sA.headingRect?.inView, { activeId: sA.activeId, rect: sA.headingRect });
  const cLast = await clickHeading(lastId);
  const sLast = await mdState("click-last-section");
  add(rec, "last-section-active", cLast && sLast.activeId === lastId && /03|换一个条件/.test(sLast.crumb), { activeId: sLast.activeId, crumb: sLast.crumb, rect: sLast.headingRect });
  // progress saved headingId
  await q.evalJS(`new Promise(r => setTimeout(r, 480))`);
  const sSaved = await mdState("last-saved");
  add(rec, "progress-headingId-saved", sSaved.prog?.headingId === lastId, { prog: sSaved.prog });
  // font size 18 -> 19 keeps explicit target
  await q.click(".reader.is-active [data-testid=aa-toggle]");
  await rafWait(q, 220);
  const fs0 = await q.evalJS(`getComputedStyle(document.querySelector('.reader.is-active .prose')).fontSize`);
  await q.click(".reader.is-active .popup-panel [aria-label=增大字号]");
  await rafWait(q, 300);
  const fs1 = await q.evalJS(`getComputedStyle(document.querySelector('.reader.is-active .prose')).fontSize`);
  await q.key("Escape", { windowsVirtualKeyCode: 27 });
  await rafWait(q, 280);
  const sFont = await mdState("font-19");
  add(rec, "font-18-to-19-keeps-target", fs0 === "18px" && fs1 === "19px" && sFont.activeId === lastId, { fs0, fs1, activeId: sFont.activeId, crumb: sFont.crumb });
  // theme round trip keeps target
  await q.click(".reader.is-active [data-testid=more-toggle]");
  await rafWait(q, 200);
  await q.click(".reader.is-active [data-testid=theme-toggle]");
  await rafWait(q, 300);
  const thDark = await evalObj(q, () => ({ theme: document.documentElement.dataset.theme }));
  const sTheme = await mdState("theme-switched");
  add(rec, "theme-switch-keeps-target", thDark.theme === "dark" && sTheme.activeId === lastId, { theme: thDark.theme, activeId: sTheme.activeId });
  // switch to h-小结-1, add bookmark; then h-小结 add bookmark -> two distinct
  await clickHeading(idB);
  await q.click(".reader.is-active [data-testid=bookmark-toggle]");
  await rafWait(q, 300);
  const bmB = await mdState("bm-second");
  add(rec, "bookmark-second-summary-anchor", bmB.bookmarks.length === 1 && bmB.bookmarks[0].anchor.headingId === idB && bmB.bmLabel === "移除书签", bmB.bookmarks);
  await clickHeading(idA);
  await q.click(".reader.is-active [data-testid=bookmark-toggle]");
  await rafWait(q, 300);
  const bmAB = await mdState("bm-both");
  const titles = bmAB.bookmarks.map((b) => b.title);
  add(rec, "two-same-name-bookmarks-distinct", bmAB.bookmarks.length === 2 && new Set(bmAB.bookmarks.map((b) => b.anchor.headingId)).size === 2 && new Set(titles).size === 2, { titles, anchors: bmAB.bookmarks.map((b) => b.anchor.headingId) });
  // bookmarks tab shows 2 and remove first-summary only
  await q.click(".reader.is-active [data-testid=side-tab-bookmarks]");
  await rafWait(q, 250);
  const bmView = await evalObj(q, () => ({ items: [...document.querySelectorAll('.reader.is-active .bookmark-item')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()) }));
  add(rec, "bookmarks-tab-lists-two", bmView.items.length === 2, bmView.items);
  // jump from top via bookmark for h-小结-1
  await q.click(".reader.is-active [data-testid=side-tab-outline]");
  await rafWait(q, 200);
  await q.evalJS(`(() => { const c = document.querySelector('.reader.is-active .reader-main.content'); c.scrollTop = 0; c.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); return c.scrollTop; })()`);
  await rafWait(q, 420);
  const sTop = await mdState("scrolled-to-top");
  await q.click(".reader.is-active [data-testid=side-tab-bookmarks]");
  await rafWait(q, 250);
  const bmJumpRes = await q.evalJS(`(() => { const items = [...document.querySelectorAll('.reader.is-active .bookmark-item')]; const item = items.find(e => /沿着一条路/.test(e.innerText) || e.innerText.includes('小结 · 02')); if (!item) return { ok: false, texts: items.map(e => e.innerText) }; item.querySelector('.bm-main').click(); return { ok: true }; })()`);
  await rafWait(q, 500);
  await q.click(".reader.is-active [data-testid=side-tab-outline]");
  await rafWait(q, 260);
  const sJump = await mdState("bookmark-jump");
  add(rec, "bookmark-jump-to-second-xiaojie", bmJumpRes.ok && sJump.activeId === idB && sJump.headingRect?.inView, { top: sTop.activeId, jump: bmJumpRes, activeId: sJump.activeId, rect: sJump.headingRect, crumb: sJump.crumb });
  await q.click(".reader.is-active [data-testid=side-tab-bookmarks]");
  await rafWait(q, 240);
  // remove bookmark h-小结 via its item's remove button; remaining is h-小结-1
  const remRes = await q.evalJS(`(() => { const items = [...document.querySelectorAll('.reader.is-active .bookmark-item')]; const item = items.find(e => e.innerText.includes('小结 · 01') || !/沿着一条路/.test(e.innerText) && e.innerText.includes('小结')); if (!item) return { ok: false, texts: items.map(e => e.innerText) }; item.querySelector('button[aria-label="移除书签"]')?.click(); return { ok: true }; })()`);
  await rafWait(q, 320);
  const bmAfterRem = await mdState("after-remove-one");
  add(rec, "remove-one-same-name-keeps-other", remRes.ok && bmAfterRem.bookmarks.length === 1 && bmAfterRem.bookmarks[0].anchor.headingId === idB, { rem: remRes, left: bmAfterRem.bookmarks });
  // set active to h-小结-1 then restart with same profile and file
  await q.click(".reader.is-active [data-testid=side-tab-outline]");
  await rafWait(q, 200);
  await clickHeading(idB);
  await q.evalJS(`new Promise(r => setTimeout(r, 520))`);
  const sBeforeRestart = await mdState("before-restart");
  const profile = q.profile;
  await q.close(); q = null; curQ = null;
  const q2 = await launchQuire({ exe, outDir, profile, files: [path.join(samplesDir, "图的遍历.md")], tag: "b1-md-restart" });
  curQ = q2;
  await q2.waitFor(`!!document.querySelector('.reader.is-active .prose') && document.querySelectorAll('.reader.is-active .side-outline').length >= 7`, { timeout: 20000, label: "md restart" });
  await q2.metrics(1320, 860, 1);
  await rafWait(q2, 900);
  const sRestart = await mdState("after-restart");
  rec.data.restart = { before: { activeId: sBeforeRestart.activeId, prog: sBeforeRestart.prog }, after: { activeId: sRestart.activeId, crumb: sRestart.crumb, rect: sRestart.headingRect, prog: sRestart.prog, bookmarks: sRestart.bookmarks } };
  add(rec, "restart-restores-pinned-heading", sRestart.activeId === idB && sRestart.headingRect?.inView && sRestart.bookmarks.length === 1 && sRestart.bookmarks[0].anchor.headingId === idB, rec.data.restart.after);
  await q2.close();
});

result.finishedAt = new Date().toISOString();
const summary = { tag, exe, cases: Object.fromEntries(Object.entries(result.cases).map(([k, v]) => [k, { ok: v.ok, checks: v.checks.map((c) => ({ id: c.id, ok: c.ok })), error: v.error || null }])) };
result.summary = summary;
writeJson(path.join(outDir, `batch1-${tag}.json`), result);
console.log("SUMMARY " + JSON.stringify(Object.fromEntries(Object.entries(summary.cases).map(([k, v]) => [k, v.ok]))));
process.exit(0);