import fs from "node:fs";
const med = (a) => { const x = a.filter(v => typeof v === "number" && !Number.isNaN(v)).sort((p,q)=>p-q); if(!x.length) return null; const m = Math.floor(x.length/2); return x.length%2 ? x[m] : Math.round((x[m-1]+x[m])/2*10)/10; };
const rows = {};
for (const label of ["old","new"]) {
  const s = JSON.parse(fs.readFileSync(`verification/daynight-v1/data/bench-${label}.json`,"utf8"));
  const R = s.results;
  const gets = (f) => R.map(f).filter(v => v !== null && v !== undefined);
  const turns = R.flatMap(r => r.turnMs);
  rows[label] = {
    rounds: R.length,
    connectMs: gets(r=>r.timestamps.connectMs), domMs: gets(r=>r.timestamps.domReadyMs), firstBmpMs: gets(r=>r.timestamps.firstBitmapMs),
    turnMed: med(turns), turnAll: turns,
    jumpMs: gets(r=>r.jumpMs), zoomMs: gets(r=>r.zoomMs), themeMs: gets(r=>r.themeSwitchMs),
    switchBench: gets(r=>r.switchToBenchMs ? r.switchToBenchMs : []), switchTxt: gets(r=>r.switchToTxtMs ? r.switchToTxtMs : []),
    wsInit: gets(r=>r.memory.initial.wsMiB), wsAfter: gets(r=>r.memory.after.wsMiB), wsIdle: gets(r=>r.memory.idle30s.wsMiB), wsPeak: gets(r=>r.memory.peak.wsMiB),
    privInit: gets(r=>r.memory.initial.privateMiB), privAfter: gets(r=>r.memory.after.privateMiB), privIdle: gets(r=>r.memory.idle30s.privateMiB), privPeak: gets(r=>r.memory.peak.privateMiB),
    wv: [...new Set(gets(r=>r.memory.initial.webviewCount))], zoomPct: R.map(r=>r.zoomPct), tabs: R.map(r=>r.tabs?.length ?? 0), gone: R.map(r=>r.debugSurfaceGone?.gone), stopMethods: [...new Set(R.map(r=>r.stopMethod))],
  };
}
for (const label of ["old","new"]) {
  const r = rows[label];
  console.log("=== " + label + " ===");
  const line = (name, arr, unit="ms") => console.log(name.padEnd(14), "median=", med(arr), unit, " raw=", JSON.stringify(arr));
  line("connect", r.connectMs); line("domReady", r.domMs); line("firstBitmap", r.firstBmpMs); line("turns(50)", r.turnAll); line("jump", r.jumpMs); line("zoom", r.zoomMs); line("theme", r.themeMs);
  console.log("switchBench", JSON.stringify(r.switchBench), "switchTxt", JSON.stringify(r.switchTxt));
  line("WS init", r.wsInit, "MiB"); line("WS after", r.wsAfter, "MiB"); line("WS idle30", r.wsIdle, "MiB"); line("WS peak", r.wsPeak, "MiB");
  line("Priv init", r.privInit, "MiB"); line("Priv after", r.privAfter, "MiB"); line("Priv idle30", r.privIdle, "MiB"); line("Priv peak", r.privPeak, "MiB");
  console.log("webviewCount", JSON.stringify(r.wv), "zoomPct", JSON.stringify(r.zoomPct), "tabs", JSON.stringify(r.tabs), "gone", JSON.stringify(r.gone), "stop", JSON.stringify(r.stopMethods));
}
fs.writeFileSync("verification/daynight-v1/logs/bench-summary.json", JSON.stringify(rows, null, 2));
