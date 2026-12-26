// Minimal CDP client for driving the real Quire WebView2 window in regression tests.
// Usage: import { connect } from "./cdp.mjs"; const c = await connect(9333);
import fs from "node:fs";

export async function connect(port = 9333) {
  let targets;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      targets = await res.json();
      if (targets.some((t) => t.type === "page" && t.url.startsWith("http"))) break;
    } catch {
      /* app still starting */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const page = (targets || []).find((t) => t.type === "page" && t.url.startsWith("http"));
  if (!page) throw new Error("No Quire WebView2 page target found on port " + port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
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
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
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
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new Error(`waitFor timed out (${label}); last=${JSON.stringify(last)}`);
  }

  async function screenshot(file) {
    const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.mkdirSync(file.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  }

  async function insertText(text) {
    await send("Input.insertText", { text });
  }

  async function key(key, code = key, windowsVirtualKeyCode = 0, modifiers = 0) {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
  }

  return { send, evaluate, waitFor, screenshot, insertText, key, close: () => ws.close() };
}

/** Poll until a freshly launched app answers on CDP. */
export async function waitApp(port = 9333) {
  return await connect(port);
}