// 阅读进度 quire.progress.v1 可靠性：真实 exe + 独立 WebView2 配置，只注入进度键故障。
// 复用 harness.mjs 与「图的遍历.md」；鼠标点击两个同名「小结」。
// 用法: node verification/daynight-v2/scripts/check-progress.mjs --exe <exe> --out <dir>
import fs from "node:fs";
import path from "node:path";
import { launchQuire, parseArgs, ensureDirs, writeJson, sleep } from "./harness.mjs";

const args = parseArgs();
const exe = path.resolve(args.exe || path.join("builds", "0.2.0-daynight-local2", "quire.exe"));
const outDir = path.resolve(args.out || path.join("verification", "daynight-v2", "evidence", "progress"));
ensureDirs(outDir);
const fixture = path.resolve("verification/daynight-v2/evidence/batch2/fixtures/main/图的遍历.md");
const docB = path.resolve("verification/daynight-v2/evidence/batch2/fixtures/team/notes.md");
const KEY = "quire.progress.v1";
const aKey = fixture.toLowerCase();
const bKey = docB.toLowerCase();
const rec = { name: "progress", startedAt: new Date().toISOString(), exe, checks: [], scenarios: {} };

function check(scenario, id, ok, detail) {
  rec.checks.push({ scenario, id, ok: !!ok, detail });
}
const readyExpr = `(() => !!document.querySelector('.reader.is-active .prose') && document.querySelectorAll('.reader.is-active .side-outline').length >= 7)()`;

async function snapshot(q) {
  return JSON.parse(await q.evalJS(`JSON.stringify((() => {
    const r = document.querySelector('.reader.is-active');
    const content = r?.querySelector('.reader-main.content');
    const act = r?.querySelector('.side-outline.active');
    const all = [...(r?.querySelectorAll('.side-outline') || [])];
    let ids = all.map((e) => e.dataset.headingId || null);
    if (ids.some((x) => !x)) {
      const heads = [...(r?.querySelectorAll('.prose h1,.prose h2,.prose h3,.prose h4,.prose h5,.prose h6') || [])];
      if (heads.length === all.length) ids = heads.map((h) => h.id || null);
    }
    const id = act?.dataset.headingId || (act ? ids[all.indexOf(act)] : null);
    let inView = false;
    if (id && r) { const h = r.querySelector('#' + CSS.escape(id)); const cr = content?.getBoundingClientRect(); const b = h?.getBoundingClientRect(); inView = !!(cr && b && b.bottom > cr.top + 10 && b.top < cr.bottom - 10); }
    let raw = null; try { raw = (window.__origProgressGet || Storage.prototype.getItem).call(localStorage, '${KEY}'); } catch {}
    let parsed = null; try { parsed = raw ? JSON.parse(raw) : null; } catch {}
    const notices = [...document.querySelectorAll('[data-testid="unsaved-notice"],[data-testid="progress-unsaved-notice"],[data-testid="progress-recovery-notice"]')].map((e) => ({ testid: e.dataset.testid, text: (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim() }));
    return {
      activeId: id || null,
      activeText: act?.textContent?.trim() || null,
      crumb: (r?.querySelector('.doc-crumb')?.innerText || '').replace(/\\s+/g, ' ').trim(),
      inView, raw, parsed,
      a: parsed && typeof parsed === 'object' ? parsed[${JSON.stringify(aKey)}] ?? null : null,
      b: parsed && typeof parsed === 'object' ? parsed[${JSON.stringify(bKey)}] ?? null : null,
      notices,
      retryExists: !!document.querySelector('[data-testid="retry-save"]'),
      repairExists: !!document.querySelector('[data-testid="progress-repair"]'),
      backupRaw: (() => { try { return (window.__origProgressGet || Storage.prototype.getItem).call(localStorage, 'quire.progress.v1.corrupt-backup'); } catch { return null; } })(),
    };
  })())`));
}

async function prepareProfile(profile, raw) {
  fs.rmSync(profile, { recursive: true, force: true });
  ensureDirs(profile);
  const q = await launchQuire({ exe, outDir, profile, files: [], tag: "prep" });
  try {
    await q.waitFor(`!!document.querySelector('.home')`, { timeout: 20000, label: "home prep" });
    await q.evalJS(`(() => { localStorage.setItem('${KEY}', ${JSON.stringify(raw)}); localStorage.removeItem('quire.progress.v1.corrupt-backup'); return localStorage.getItem('${KEY}'); })()`);
    await sleep(900);
    // reload 一次强制把 localStorage 从 LevelDB 重新读出，确认预置值已真正落盘后再关闭。
    try { await q.evalJS(`location.reload()`); } catch {}
    await sleep(1100);
    await q.waitFor(`!!document.querySelector('.home')`, { timeout: 20000, label: "home prep reload" });
    const got = await q.evalJS(`localStorage.getItem('${KEY}')`);
    if (got !== raw) throw new Error(`prepareProfile did not persist prep value: ${got}`);
    await sleep(400);
  } finally { await q.close(); }
  await sleep(250);
}

async function openFixture(profile) {
  const q = await launchQuire({ exe, outDir, profile, files: [fixture], tag: "run" });
  await q.metrics(1320, 860, 1);
  await q.waitFor(readyExpr, { timeout: 20000, label: "md reader" });
  await sleep(750);
  return q;
}

const clickHeading = async (q, id, wait = 750) => {
  await q.mouseClick(`.reader.is-active .side-outline[data-heading-id="${id}"]`, 0, wait);
  await sleep(120);
  return snapshot(q);
};

const initialB = JSON.stringify({ [bKey]: { page: 7 } }, null, 2);

// 1) 正常保存 + 重启回跳
async function runNormal() {
  const profile = path.join(outDir, "profiles", "normal");
  await prepareProfile(profile, initialB);
  let q = await openFixture(profile);
  try {
    const s = await clickHeading(q, "h-小结-1");
    const saved = await snapshot(q);
    check("normal", "save-second-summary-keeps-B", s.activeId === "h-小结-1" && s.b?.page === 7 && s.a?.headingId === "h-小结-1" && s.notices.length === 0,
      { activeId: s.activeId, a: s.a, b: s.b, notices: s.notices });
    rec.scenarios.normal = { saved };
  } finally { await q.close(); }
  await sleep(300);
  q = await openFixture(profile);
  try {
    const r = await snapshot(q);
    check("normal", "restart-restores-second-summary", r.activeId === "h-小结-1" && r.inView && r.b?.page === 7,
      { activeId: r.activeId, inView: r.inView, crumb: r.crumb, a: r.a, b: r.b });
    rec.scenarios.normal.restart = r;
  } finally { await q.close(); }
}

// 2) 仅写入进度键抛配额异常
async function runWriteFailure() {
  const profile = path.join(outDir, "profiles", "writefail");
  await prepareProfile(profile, initialB);
  let q = await openFixture(profile);
  try {
    const base = await clickHeading(q, "h-小结");
    await q.evalJS(`(() => { window.__origProgressSet = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === '${KEY}') throw new DOMException('QuotaExceededError: progress-only injection', 'QuotaExceededError'); return window.__origProgressSet.call(this, k, v); }; return true; })()`);
    const fail = await clickHeading(q, "h-小结-1");
    const notice = fail.notices.find((n) => /进度/.test(n.text) && /未保存|保存失败|未写入/.test(n.text));
    check("writefail", "session-keeps-new-position", fail.activeId === "h-小结-1", { activeId: fail.activeId, crumb: fail.crumb });
    check("writefail", "disk-still-old-A-and-B", fail.a?.headingId === "h-小结" && fail.b?.page === 7 && fail.raw === base.raw, { a: fail.a, b: fail.b, rawUnchanged: fail.raw === base.raw });
    check("writefail", "progress-unsaved-notice-visible", !!notice, { notices: fail.notices });
    await q.screenshot(path.join(outDir, "progress-writefail.png"));
    await q.evalJS(`(() => { Storage.prototype.setItem = window.__origProgressSet; return true; })()`);
    const retryClicked = await q.evalJS(`(() => { const b = document.querySelector('[data-testid="retry-save"]'); if (!b) return false; b.click(); return true; })()`);
    await sleep(750);
    const recovered = await snapshot(q);
    check("writefail", "retry-persists-new-position-and-clears-notice", retryClicked && recovered.a?.headingId === "h-小结-1" && recovered.b?.page === 7 && recovered.notices.length === 0,
      { retryClicked, a: recovered.a, b: recovered.b, notices: recovered.notices, activeId: recovered.activeId });
    rec.scenarios.writefail = { base, fail, retryClicked, recovered };
  } finally { await q.close(); }
}

// 3) 仅下一次读取失败，写入可用
async function runReadFailure() {
  const profile = path.join(outDir, "profiles", "readfail");
  await prepareProfile(profile, initialB);
  const q = await openFixture(profile);
  try {
    await q.evalJS(`(() => { window.__origProgressGet = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { if (k === '${KEY}') throw new DOMException('SecurityError: progress-only read injection', 'SecurityError'); return window.__origProgressGet.call(this, k); }; return true; })()`);
    const fail = await clickHeading(q, "h-小结-1");
    check("readfail", "failed-read-does-not-destroy-old-table", fail.b?.page === 7 && fail.raw === initialB, { rawUnchanged: fail.raw === initialB, raw: fail.raw, b: fail.b });
    check("readfail", "session-keeps-new-position-during-read-failure", fail.activeId === "h-小结-1", { activeId: fail.activeId, notices: fail.notices });
    await q.screenshot(path.join(outDir, "progress-readfail.png"));
    await q.evalJS(`(() => { Storage.prototype.getItem = window.__origProgressGet; return true; })()`);
    const retryClicked = await q.evalJS(`(() => { const b = document.querySelector('[data-testid="retry-save"]'); if (!b) return false; b.click(); return true; })()`);
    await sleep(800);
    let merged = await snapshot(q);
    if (!retryClicked && merged.a?.headingId !== "h-小结-1") {
      // 若实现选择在下一次导航时自然合并，则再点一次当前目标触发保存（不改位置）。
      merged = await clickHeading(q, "h-小结-1");
    }
    check("readfail", "recovered-read-merges-A-and-keeps-B", merged.b?.page === 7 && Object.keys(merged.b || {}).length === 1 && merged.a?.headingId === "h-小结-1",
      { retryClicked, a: merged.a, b: merged.b, activeId: merged.activeId, notices: merged.notices });
    rec.scenarios.readfail = { fail, retryClicked, merged };
  } finally { await q.close(); }
}

// 4) 原键是损坏的 JSON
async function runCorrupt() {
  const profile = path.join(outDir, "profiles", "corrupt");
  const corruptRaw = "{not-valid-progress-json";
  await prepareProfile(profile, corruptRaw);
  const q = await openFixture(profile);
  try {
    const initial = await snapshot(q);
    const after = await clickHeading(q, "h-小结-1");
    const notice = after.notices.find((n) => /进度/.test(n.text) && /损坏|无法读取|恢复|重置|备份/.test(n.text));
    check("corrupt", "navigation-never-silently-overwrites-corrupt-raw", after.raw === corruptRaw,
      { rawUnchanged: after.raw === corruptRaw, raw: after.raw });
    check("corrupt", "clear-recovery-notice-and-action", !!notice && after.repairExists,
      { notices: after.notices, repairExists: after.repairExists, initialNotices: initial.notices });
    await q.screenshot(path.join(outDir, "progress-corrupt.png"));
    const clicked = await q.evalJS(`(() => { const b = document.querySelector('[data-testid="progress-repair"]'); if (!b) return false; b.click(); return true; })()`);
    await sleep(800);
    const repaired = await snapshot(q);
    let parsed = null;
    try { parsed = JSON.parse(repaired.raw || ""); } catch {}
    check("corrupt", "repair-backups-raw-and-rebuilds-valid-table", clicked && repaired.backupRaw === corruptRaw && !!parsed && parsed[aKey]?.headingId === "h-小结-1",
      { clicked, backupMatches: repaired.backupRaw === corruptRaw, a: parsed?.[aKey] ?? null, notices: repaired.notices });
    rec.scenarios.corrupt = { corruptRaw, initial, after, clicked, repaired };
  } finally { await q.close(); }
}

try {
  await runNormal();
  await runWriteFailure();
  await runReadFailure();
  await runCorrupt();
  rec.ok = rec.checks.length >= 12 && rec.checks.every((c) => c.ok);
} catch (e) {
  rec.error = String(e?.stack || e);
  rec.ok = false;
}
rec.finishedAt = new Date().toISOString();
writeJson(path.join(outDir, "progress.json"), rec);
console.log(rec.ok ? "PASS" : "FAIL", "progress", rec.checks.map((c) => `${c.ok ? "ok" : "NO"}:${c.scenario}/${c.id}`).join(" "), rec.error || "");
process.exit(0);