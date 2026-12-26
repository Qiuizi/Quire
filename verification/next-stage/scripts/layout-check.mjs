// Layout / scaling audit on the real new exe via CDP device metrics emulation.
import { connect } from "./cdp.mjs";
const port = Number(process.argv[2] || 9333);
const outDir = process.argv[3] || "verification/next-stage/logs";
const c = await connect(port);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(900);
const presets = [
  [960, 640, 1, "960x640-100"],
  [1320, 860, 1, "1320x860-100"],
  [1920, 1080, 1, "1920x1080-100"],
  [1320, 860, 1.25, "1320x860-125"],
  [1320, 860, 1.5, "1320x860-150"],
];
const probe = `(() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const de = document.documentElement;
  const bad = [];
  for (const b of document.querySelectorAll('button, [role=button], a')) {
    const r = b.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const st = getComputedStyle(b);
    if (st.visibility === 'hidden' || st.display === 'none') continue;
    if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1 || r.top < -1) bad.push((b.textContent || b.getAttribute('aria-label') || b.title || b.className).trim().slice(0, 24) + '@' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + 'x' + Math.round(r.height));
  }
  const active = document.querySelector('.reader.is-active');
  const content = active?.querySelector('.content');
  const toolbar = active?.querySelector('.toolbar, .doc-tools');
  return { vw, vh, dpr: window.devicePixelRatio, scrollW: de.scrollWidth, scrollH: de.scrollHeight, overflowX: de.scrollWidth > vw + 1, overflowY: de.scrollHeight > vh + 1, contentClientW: content?.clientWidth ?? null, contentScrollW: content?.scrollWidth ?? null, contentOverflowX: content ? content.scrollWidth > content.clientWidth + 1 : null, toolbarH: toolbar ? Math.round(toolbar.getBoundingClientRect().height) : null, offscreenButtons: bad.slice(0, 5), offscreenCount: bad.length };
})()`;
for (const [w, h, dsf, name] of presets) {
  await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dsf, mobile: false });
  await sleep(450);
  const m = await c.evaluate(probe);
  await c.screenshot(`${outDir}/layout-reader-${name}.png`);
  console.log("READER", name, JSON.stringify(m));
}
// Home at 960 and 1320
await c.send("Emulation.setDeviceMetricsOverride", { width: 1320, height: 860, deviceScaleFactor: 1, mobile: false });
await sleep(300);
await c.evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(x => /首页/.test(x.textContent) && x.offsetParent!==null); if (b) b.click(); return !!b; })()`);
await sleep(600);
for (const [w, h, dsf, name] of [[960, 640, 1, "960x640-100"], [1320, 860, 1, "1320x860-100"], [1320, 860, 1.5, "1320x860-150"]]) {
  await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dsf, mobile: false });
  await sleep(450);
  const m = await c.evaluate(probe);
  await c.screenshot(`${outDir}/layout-home-${name}.png`);
  console.log("HOME", name, JSON.stringify(m));
}
await c.send("Emulation.clearDeviceMetricsOverride");
c.close();