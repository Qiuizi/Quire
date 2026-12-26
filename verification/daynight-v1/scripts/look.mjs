// 第一次看真实窗口：连接、打印状态、可选截图
// 用法：node look.mjs --port 9342 --out screens/look-1.png [--clip home|reader] [--click "selector"] [--theme light|dark]
import fs from "node:fs";
import path from "node:path";
import { connect, pngSize, sleep } from "./lib.mjs";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) {
    const k = process.argv[i].slice(2);
    const v = process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : "1";
    args[k] = v;
  }
}
const port = Number(args.port || 9342);
const c = await connect(port, { timeoutMs: 20000 });
if (args.wait) await c.waitFor(args.wait, { timeout: 15000, label: args.wait }).catch((e) => console.log("wait fail", e.message));
await sleep(Number(args.delay || 400));
if (args.eval) console.log("eval:", JSON.stringify(await c.evaluate(args.eval)));
if (args.click) console.log("click:", await c.click(args.click));
if (args.theme) {
  console.log("theme before:", await c.getTheme());
  if (args.via === "more") {
    await c.evaluate(`document.querySelector('[data-testid=more-toggle]')?.click()`);
    await sleep(200);
    await c.evaluate(`document.querySelector('[data-testid=theme-toggle]')?.click()`);
  } else if (args.via === "seg") {
    await c.evaluate(`document.querySelector('[data-testid=aa-toggle]')?.click()`);
    await sleep(200);
    await c.evaluate(`[...document.querySelectorAll('[data-testid=theme-seg] button')].find(b=>b.textContent.includes(${JSON.stringify(args.theme)}) && !b.textContent.includes('跟随'))?.click()`);
  } else {
    await c.evaluate(`document.querySelector('[data-testid=theme-toggle]')?.click()`);
  }
  await sleep(300);
  console.log("theme after:", await c.getTheme());
}
if (args.key) {
  const [k, mods] = args.key.split("+");
  await c.key(k, { ctrl: mods === "ctrl" || args.key.includes("ctrl+"), windowsVirtualKeyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0 });
  await sleep(300);
}
if (args.emulate) {
  // 让截图物理尺寸等于参考图 1554×1012（逻辑仍是 1320×860）
  const [w, h, dsf] = args.emulate.split(",").map(Number);
  await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dsf, mobile: false });
  await sleep(300);
}
if (args.out) {
  const out = path.isAbsolute(args.out) ? args.out : path.join(process.cwd(), args.out);
  await c.screenshot(out);
  console.log("screenshot:", out, pngSize(out), "viewport:", await c.viewportInfo());
}
if (args.report) {
  console.log(JSON.stringify(await c.evaluate(args.report), null, 2));
}
c.close();