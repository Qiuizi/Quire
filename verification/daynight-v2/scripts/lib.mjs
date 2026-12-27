// Generic CDP (Chrome DevTools Protocol) wrapper for driving a real Quire
// WebView2 instance. Node 22, global fetch / WebSocket.
//
// Usage:
//   import { connect, waitNoQuire, pngSize, repoRoot, sleep } from "./lib.mjs";
//   const c = await connect(9341);
//   await c.waitFor(`!!document.querySelector(".prose")`, { label: "prose" });
//   await c.screenshot(".../reader.png");
//
// Isolation: this module only talks to the debug port passed in; it never
// enumerates or kills processes by name.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..", "..");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// CDP Input.dispatchKeyEvent modifiers bitmask.
const MODIFIERS = { shift: 1, ctrl: 2, alt: 4, meta: 8 };

export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`/json responded ${res.status} on port ${port}`);
  return res.json();
}

async function waitForPageTarget(port, { timeoutMs = 20000, intervalMs = 250 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await listTargets(port);
      const page = targets.find((t) => t.type === "page" && t.url.startsWith("http"));
      if (page) return page;
    } catch {
      /* app / debug surface still coming up */
    }
    await sleep(intervalMs);
  }
  throw new Error(`No WebView2 page target on port ${port} after ${timeoutMs}ms`);
}

function textClickExpr(text) {
  const j = JSON.stringify(text);
  return `(() => {
    const sel = "button, a, [role=button], .recent-row, .recent-main, .side-item, .side-page, .side-outline, .tb-tab-main, .ob-actions button";
    const els = [...document.querySelectorAll(sel)].filter(
      (e) => e.offsetParent !== null && (e.textContent || "").trim().includes(${j})
    );
    if (!els.length) return "NOT_FOUND";
    els[0].click();
    return els[0].textContent.trim().slice(0, 60);
  })()`;
}

export async function connect(port, opts = {}) {
  const page = await waitForPageTarget(port, opts);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("WebSocket open timeout")), 10000);
    ws.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
    ws.addEventListener("error", (e) => { clearTimeout(t); reject(e); }, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP timeout (${method}) after 25000ms`));
      }, 25000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("CDP websocket closed"));
    pending.clear();
  });
  ws.addEventListener("error", () => {
    for (const { reject } of pending.values()) reject(new Error("CDP websocket error"));
    pending.clear();
  });

  async function evaluate(expression, awaitPromise = true) {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error("Eval failed: " + (d.exception?.description || d.text));
    }
    return r.result?.value;
  }

  async function waitFor(expression, { timeout = 8000, interval = 120, label = expression } = {}) {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeout) {
      try {
        last = await evaluate(expression);
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await sleep(interval);
    }
    throw new Error(`waitFor timed out (${label}); last=${JSON.stringify(last)}`);
  }

  async function screenshot(file) {
    const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  }

  /**
   * Click by CSS selector or by visible text.
   * A locator starting with `.`, `#`, `[`, or a word char is treated as a
   * selector; everything else is matched against clickable elements' text.
   */
  async function click(locator) {
    const expr = /^[.#\[\w:-]/.test(locator)
      ? `(() => { const el = document.querySelector(${JSON.stringify(locator)}); if (!el) return "NOT_FOUND"; el.click(); return true; })()`
      : textClickExpr(locator);
    const res = await evaluate(expr);
    if (res === "NOT_FOUND") throw new Error(`click: element not found: ${locator}`);
    return res;
  }

  async function insertText(text) {
    await send("Input.insertText", { text });
  }

  /**
   * Dispatch a key press. Combos: key("o", { ctrl: true }).
   * modifiers: explicit CDP bitmask OR ctrl/shift/alt/meta booleans.
   */
  async function key(keyName, { code, windowsVirtualKeyCode = 0, modifiers = 0, ctrl = false, shift = false, alt = false, meta = false } = {}) {
    let mod = modifiers;
    if (ctrl) mod |= MODIFIERS.ctrl;
    if (shift) mod |= MODIFIERS.shift;
    if (alt) mod |= MODIFIERS.alt;
    if (meta) mod |= MODIFIERS.meta;
    const base = {
      type: "keyDown",
      key: keyName,
      code: code || keyName,
      windowsVirtualKeyCode,
      modifiers: mod,
    };
    await send("Input.dispatchKeyEvent", base);
    await send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  }

  async function viewportInfo() {
    return evaluate(`({ innerWidth: innerWidth, innerHeight: innerHeight, devicePixelRatio: devicePixelRatio })`);
  }

  async function getTheme() {
    return evaluate(`document.documentElement.dataset.theme || document.documentElement.style.colorScheme || null`);
  }

  /**
   * Try to size the window to width × height via CDP Browser.setWindowBounds,
   * falling back to window.resizeTo / moveTo. Returns what was actually used.
   */
  async function setWindowBounds(width, height) {
    try {
      const { windowId } = await send("Browser.getWindowForTarget", {});
      await send("Browser.setWindowBounds", {
        windowId,
        bounds: { width, height, windowState: "normal" },
      });
      return { method: "cdp", ok: true, windowId };
    } catch (e) {
      await evaluate(`(() => { window.resizeTo(${width}, ${height}); window.moveTo(0, 0); return true; })()`);
      return { method: "window-resizeTo", ok: true, fallbackError: String(e) };
    }
  }

  async function waitForText(text, opts = {}) {
    return waitFor(
      `(() => [...document.querySelectorAll("button,a,[role=button],.recent-row,.side-item,.side-page,.side-outline")].some(e => e.offsetParent !== null && (e.textContent||"").includes(${JSON.stringify(text)})))()`,
      opts
    );
  }

  return {
    send,
    evaluate,
    waitFor,
    screenshot,
    click,
    insertText,
    key,
    viewportInfo,
    getTheme,
    setWindowBounds,
    waitForText,
    targets: () => listTargets(port),
    close: () => ws.close(),
  };
}

/** Poll until no page target answers on the port (debug surface gone). */
export async function waitNoQuire(port, { timeoutMs = 10000, intervalMs = 200 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await listTargets(port);
      const page = targets.find((t) => t.type === "page" && t.url.startsWith("http"));
      if (!page) return { gone: true };
    } catch {
      return { gone: true };
    }
    await sleep(intervalMs);
  }
  return { gone: false, note: "page target still answering" };
}

/** Read PNG width/height from the IHDR chunk (bytes 16..23, big-endian). */
export function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG: " + file);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
