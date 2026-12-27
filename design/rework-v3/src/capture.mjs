// Renders the three mockup HTML files in headless Edge at exactly 1320×860 and
// saves full-resolution PNGs under design/rework-v3/shots/.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect } from "../../../verification/next-stage/scripts/cdp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const profileTag = `quire-v3-capture-${process.pid}-${Date.now()}`;
const profile = path.join(os.tmpdir(), profileTag);
const port = 9466;
const webPort = 18991;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function killEdgeProfile() {
  if (process.platform === "win32") {
    spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileTag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: "ignore" }
    );
  }
}

const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".js": "text/javascript" };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, urlPath === "/" ? "quiet.html" : urlPath);
  if (!file.startsWith(root) || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(webPort, "127.0.0.1", r));

try {
  fs.rmSync(profile, { recursive: true, force: true });
} catch {}
const edge = spawn(
  EDGE,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--force-device-scale-factor=1",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=1320,860`,
    `http://127.0.0.1:${webPort}/quiet.html?shot=1`,
  ],
  { stdio: "ignore" }
);

const jobs = [
  ["quiet.html", "01-quiet.png"],
  ["sidebar.html", "02-sidebar.png"],
  ["parallel.html", "03-parallel.png"],
];

const metrics = {};
let c;
try {
  c = await connect(port);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1320, height: 860, deviceScaleFactor: 1, mobile: false });
  for (const [file, out] of jobs) {
    await c.send("Page.navigate", { url: `http://127.0.0.1:${webPort}/${file}?shot=1` });
    await sleep(750);
    await c.evaluate(`document.fonts.ready.then(() => true)`);
    await sleep(350);
    const m = await c.evaluate(`(() => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const de = document.documentElement;
      const clipped = [];
      for (const el of document.querySelectorAll("#stage *")) {
        if (el.closest("[hidden]") || el.closest(".content")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > 1320.5 || r.bottom > 860.5 || r.left < -0.5 || r.top < -0.5) {
          const cn = el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || el.tagName;
          clipped.push(cn + ":" + Math.round(r.left) + "," + Math.round(r.top) + "," + Math.round(r.width) + "x" + Math.round(r.height));
        }
      }
      const r2 = (el) => el ? { top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom), left: Math.round(el.getBoundingClientRect().left), width: Math.round(el.getBoundingClientRect().width) } : null;
      const panes = [...document.querySelectorAll(".pane")].map((p) => {
        const content = p.querySelector(".content");
        const pEl = p.querySelector(".sec p");
        const cs = pEl ? getComputedStyle(pEl) : null;
        return {
          cls: p.className,
          content: r2(content),
          scroll: [content.scrollWidth, content.scrollHeight, content.clientWidth, content.clientHeight],
          overflowX: content.scrollWidth - content.clientWidth,
          page: r2(p.querySelector(".page")),
          h1: r2(p.querySelector("h1")),
          h2: r2(p.querySelector(".sec-title")),
          figure: r2(p.querySelector(".figure")),
          table: r2(p.querySelector(".table-block")),
          tableHead: r2(p.querySelector(".data-table thead")),
          firstRow: r2(p.querySelector(".data-table tbody tr")),
          rows: p.querySelectorAll(".data-table tbody tr").length,
          pFont: cs ? cs.fontFamily : null,
          pSize: cs ? cs.fontSize : null,
          pLh: cs ? cs.lineHeight : null,
          charsPerLine: pEl ? Math.round(pEl.getBoundingClientRect().width / parseFloat(cs.fontSize)) : null,
          head: r2(p.querySelector(".pane-head")),
          foot: r2(p.querySelector(".pane-foot")),
          bar: r2(p.querySelector(".pbar")),
        };
      });
      return {
        bodyClass: document.body.className,
        inner: [innerWidth, innerHeight],
        docScroll: [de.scrollWidth, de.scrollHeight],
        stage: { x: st.x, y: st.y, w: st.width, h: st.height },
        panes,
        clipped: clipped.slice(0, 15),
        clippedCount: clipped.length,
      };
    })()`);
    metrics[file] = m;
    await c.screenshot(path.join(root, "shots", out));
    console.log("CAPTURED", out, JSON.stringify(m.panes.map((p) => ({ cls: p.cls, h1: p.h1, h2: p.h2, fig: p.figure, tableHead: p.tableHead, firstRow: p.firstRow, cpl: p.charsPerLine, overflowX: p.overflowX })), null, 0), "clipped:", m.clippedCount);
  }
  fs.mkdirSync(path.join(root, "checks"), { recursive: true });
  fs.writeFileSync(path.join(root, "checks", "capture-metrics.json"), JSON.stringify(metrics, null, 2));
} finally {
  try { c?.close(); } catch {}
  try { killEdgeProfile(); } catch {}
  await sleep(700);
  try { server.close(); } catch {}
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(300); }
  }
}
