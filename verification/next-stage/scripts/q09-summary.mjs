// Aggregate Q09 benchmark JSON files (3 fresh-profile runs per build) into medians / ranges.
import fs from "node:fs";
import path from "node:path";
const dir = path.join(process.cwd(), "verification", "next-stage", "logs");
const read = (v, r) => JSON.parse(fs.readFileSync(path.join(dir, `q09-bench-${v}-bench-${v}-r${r}.json`), "utf8"));
const med = (a) => { const s = a.filter((x) => typeof x === "number").sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 10) / 10; };
const rng = (a) => { const s = a.filter((x) => typeof x === "number").sort((x, y) => x - y); return s.length ? [s[0], s[s.length - 1]] : null; };
const fmt = (v, r) => (v === null || v === undefined ? "n/a" : `${v}${r ? ` (${r[0]}–${r[1]})` : ""}`);
const out = {};
for (const ver of ["old", "new"]) {
  const runs = [1, 2, 3].map((r) => read(ver, r));
  const turns = runs.map((x) => x.turnMs);
  const allTurns = turns.flat();
  const perRunTurnMed = turns.map((t) => med(t));
  const switchesB = runs.flatMap((x) => x.switchToBenchMs).filter((x) => typeof x === "number");
  const switchesT = runs.flatMap((x) => x.switchToTxtMs).filter((x) => typeof x === "number");
  const mem = (fn) => med(runs.map(fn));
  const memRange = (fn) => rng(runs.map(fn));
  out[ver] = {
    runs: runs.map((x) => ({ leaf: x.leaf, timestamps: x.timestamps, turnMs: x.turnMs, jumpMs: x.jumpMs, zoomMs: x.zoomMs, switchToBenchMs: x.switchToBenchMs, switchToTxtMs: x.switchToTxtMs, info: x.info })),
    medians: {
      tConnectMs: med(runs.map((x) => x.timestamps.tConnectMs)), domReadyMs: med(runs.map((x) => x.timestamps.domReadyMs)),
      firstBitmapMs: med(runs.map((x) => x.timestamps.firstBitmapMs)), firstBitmapRange: rng(runs.map((x) => x.timestamps.firstBitmapMs)),
      turnMedianMs: med(allTurns), turnRange: rng(allTurns), turnPerRunMedians: perRunTurnMed, turnSumMedian: med(turns.map((t) => t.reduce((a, b) => a + (b ?? 0), 0))),
      jumpMs: med(runs.map((x) => x.jumpMs)), jumpRange: rng(runs.map((x) => x.jumpMs)),
      zoomMs: med(runs.map((x) => x.zoomMs)), zoomRange: rng(runs.map((x) => x.zoomMs)),
      zoomWBefore: runs[0].zoomWBefore, zoomWAfter: runs[0].zoomWAfter, zoomPct: [runs[0].zoomBefore, runs[0].zoomAfter],
      switchToBenchMs: med(switchesB), switchToBenchRange: rng(switchesB), switchToTxtMs: med(switchesT), switchToTxtRange: rng(switchesT), switchSamples: { bench: switchesB, txt: switchesT },
    },
    memoryMB: {
      initialWs: { median: mem((x) => x.memInitial.totalWsMB), range: memRange((x) => x.memInitial.totalWsMB) },
      afterTurnsWs: { median: mem((x) => x.memAfterTurns.totalWsMB), range: memRange((x) => x.memAfterTurns.totalWsMB) },
      afterJumpWs: { median: mem((x) => x.memAfterJump.totalWsMB), range: memRange((x) => x.memAfterJump.totalWsMB) },
      afterZoomWs: { median: mem((x) => x.memAfterZoom.totalWsMB), range: memRange((x) => x.memAfterZoom.totalWsMB) },
      afterZoomPrivate: { median: mem((x) => x.memAfterZoom.totalPrivateMB), range: memRange((x) => x.memAfterZoom.totalPrivateMB) },
      quireInitialWs: { median: mem((x) => x.memInitial.quireWsMB), range: memRange((x) => x.memInitial.quireWsMB) },
    },
    cache: runs.map((x) => ({ initial: x.stats0, afterTurns: x.statsAfterTurns, afterZoom: x.statsAfterZoom, final: x.statsFinal })),
    tabs: runs.map((x) => x.tabs),
  };
}
fs.writeFileSync(path.join(dir, "q09-summary.json"), JSON.stringify(out, null, 2));
for (const ver of ["old", "new"]) {
  const m = out[ver].medians, mem = out[ver].memoryMB;
  console.log(`\n=== ${ver.toUpperCase()} ===`);
  console.log(`launch->CDP ${fmt(m.tConnectMs)} ms | CDP->DOM ${fmt(m.domReadyMs)} ms | launch->first bitmap median ${fmt(m.firstBitmapMs, m.firstBitmapRange)} ms`);
  console.log(`10 sequential turns: per-turn median ${fmt(m.turnMedianMs, m.turnRange)} ms | per-run medians ${JSON.stringify(m.turnPerRunMedians)} | 10-turn sum median ${fmt(m.turnSumMedian)} ms`);
  console.log(`jump page100: ${fmt(m.jumpMs, m.jumpRange)} ms | zoom-in: ${fmt(m.zoomMs, m.zoomRange)} ms (bitmap ${m.zoomWBefore}->${m.zoomWAfter}px, pct ${JSON.stringify(m.zoomPct)})`);
  console.log(`switch->bench: ${fmt(m.switchToBenchMs, m.switchToBenchRange)} ms | switch->txt: ${fmt(m.switchToTxtMs, m.switchToTxtRange)} ms | samples ${JSON.stringify(m.switchSamples)}`);
  console.log(`WorkingSet total MB: initial ${fmt(mem.initialWs.median, mem.initialWs.range)} | +10 turns ${fmt(mem.afterTurnsWs.median, mem.afterTurnsWs.range)} | +jump100 ${fmt(mem.afterJumpWs.median, mem.afterJumpWs.range)} | +zoom ${fmt(mem.afterZoomWs.median, mem.afterZoomWs.range)} | private after zoom ${fmt(mem.afterZoomPrivate.median, mem.afterZoomPrivate.range)} | quire.exe WS ${fmt(mem.quireInitialWs.median)}`);
}
console.log("\ncache(new):", JSON.stringify(out.new.cache[0]));
console.log("tabs old/new:", JSON.stringify(out.old.tabs), JSON.stringify(out.new.tabs));