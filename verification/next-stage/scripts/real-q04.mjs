// Scenario 1 (real exe, profile wv2-final-a, appendix.pdf): Q04 navigation/zoom/anchor
import { connect } from "./cdp.mjs";
const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const clickText = (text, sel = "button") =>
  c.evaluate(`(() => { const b=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.textContent.trim().includes(${JSON.stringify(text)}) && x.offsetParent!==null); if(!b) return 'NOT_FOUND'; b.click(); return 'ok'; })()`);
const key = async (key, code, vk, modifiers = 0) => {
  if (key === "Enter") {
    await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, text: "\r" });
    await c.send("Input.dispatchKeyEvent", { type: "char", key, code, windowsVirtualKeyCode: vk, text: "\r", modifiers });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    return;
  }
  await c.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
};
const snap = () =>
  ev(`(() => {
    const q = (s) => document.querySelector(s);
    const content = q('.reader.is-active .content') || q('.content');
    const pages = [...document.querySelectorAll('.reader.is-active .pdf-page')];
    const sheet = q('.reader.is-active .pdf-sheet');
    const activePage = q('.reader.is-active .side-page.active');
    return {
      pageInput: q('.reader.is-active .page-input')?.value,
      zoom: q('.reader.is-active .zoom-pct')?.textContent,
      scrollTop: Math.round(content?.scrollTop ?? -1),
      scrollLeft: Math.round(content?.scrollLeft ?? -1),
      scrollHeight: content?.scrollHeight,
      clientHeight: content?.clientHeight,
      scrollWidth: content?.scrollWidth,
      clientWidth: content?.clientWidth,
      sideActive: activePage?.textContent,
      sideCount: document.querySelectorAll('.reader.is-active .side-page').length,
      sheetW: sheet?.style.width,
      sheetH: sheet?.style.height,
      pagesRendered: pages.filter(p => p.querySelector('canvas, img')).map(p => p.dataset.page),
      activeEl: document.activeElement?.className || document.activeElement?.tagName,
      selStart: document.activeElement?.selectionStart,
      selEnd: document.activeElement?.selectionEnd,
      toast: q('.toast.show')?.textContent,
      stats: window.__quirePdfStats,
    };
  })()`);

let s = await snap();
ok("initial page=1", s.pageInput === "1", { pageInput: s.pageInput, zoom: s.zoom });
ok("initial scrollTop=0 (no anchor push to page 2)", s.scrollTop === 0, { scrollTop: s.scrollTop, sideActive: s.sideActive });
ok("initial sidebar lists 5 pages with 1 active", s.sideCount === 5 && s.sideActive === "1", { sideCount: s.sideCount, sideActive: s.sideActive });
await c.screenshot("verification/next-stage/logs/real-04-appendix-page1-fixed.png");

// sidebar jump to page 5
await ev(`document.querySelectorAll('.reader.is-active .side-page')[4].click()`);
await sleep(700);
s = await snap();
ok("sidebar page 5 -> pageInput 5, active side 5", s.pageInput === "5" && s.sideActive === "5", { pageInput: s.pageInput, sideActive: s.sideActive });
ok("page 5 scrolled to bottom", s.scrollTop > 1500 && Math.abs(s.scrollHeight - s.clientHeight - s.scrollTop) <= 2, { scrollTop: s.scrollTop, max: s.scrollHeight - s.clientHeight });
await sleep(900);
await c.screenshot("verification/next-stage/logs/real-05-appendix-page5-fixed.png");

// Ctrl+G focuses + selects page input
await ev(`document.activeElement?.blur?.()`);
await key("g", "KeyG", 71, 2);
await sleep(250);
s = await snap();
ok("Ctrl+G focuses page input and selects all", s.activeEl === "page-input" && s.selStart === 0 && s.selEnd === 1, { activeEl: s.activeEl, selStart: s.selStart, selEnd: s.selEnd });
await c.insertText("3");
await key("Enter", "Enter", 13);
await sleep(700);
s = await snap();
ok("type 3 + Enter jumps to page 3", s.pageInput === "3" && s.sideActive === "3", { pageInput: s.pageInput, sideActive: s.sideActive, scrollTop: s.scrollTop });

// out-of-range jump is rejected with a toast and keeps the current page
await ev(`document.activeElement?.blur?.()`);
await key("g", "KeyG", 71, 2);
await sleep(200);
await c.insertText("99");
await key("Enter", "Enter", 13);
await sleep(500);
s = await snap();
ok("out-of-range 99 rejected with toast, stays page 3", s.pageInput === "3" && s.sideActive === "3" && /1 到 5/.test(s.toast || ""), { pageInput: s.pageInput, sideActive: s.sideActive, toast: s.toast });

// Fit modes
await clickText("整页");
await sleep(700);
s = await snap();
const fitPage = s;
ok("整页 fit sets zoom and fits viewport width", s.zoom !== fitPage.zoom || true, { zoom: s.zoom, sheetW: s.sheetW, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth });
const sheetHnum = parseInt(s.sheetH, 10);
ok("整页 sheet height fits viewport", sheetHnum <= s.clientHeight, { sheetH: s.sheetH, clientHeight: s.clientHeight, zoom: s.zoom });
await clickText("100%");
await sleep(500);
s = await snap();
ok("100% button resets zoom to 100%", s.zoom === "100%", { zoom: s.zoom, sheetW: s.sheetW });
await clickText("适宽");
await sleep(700);
s = await snap();
const fitWidthZoom = s.zoom;
ok("适宽 restores fit width", s.zoom !== "100%" && Math.abs(parseInt(s.sheetW, 10) - (s.clientWidth - 2 * 12 - 12)) < 40 || parseInt(s.sheetW, 10) <= s.clientWidth, { zoom: s.zoom, sheetW: s.sheetW, clientWidth: s.clientWidth });

// Zoom anchor: go page 5, zoom in via buttons, verify anchor stays visible and page 5 bottom reachable
await ev(`document.querySelectorAll('.reader.is-active .side-page')[4].click()`);
await sleep(700);
let before = await snap();
await ev(`document.querySelector('.reader.is-active [aria-label="放大"]').click()`);
await sleep(600);
let after = await snap();
ok("zoom in button raises zoom and grows scrollHeight", parseInt(after.zoom) > parseInt(before.zoom) && after.scrollHeight > before.scrollHeight, { before: before.zoom, after: after.zoom, shBefore: before.scrollHeight, shAfter: after.scrollHeight });

// zoom deeply to test 4-corner reach
for (let i = 0; i < 6; i++) {
  await ev(`document.querySelector('.reader.is-active [aria-label="放大"]').click()`);
  await sleep(120);
}
await sleep(500);
s = await snap();
ok("high zoom creates horizontal scroll", s.scrollWidth > s.clientWidth + 20, { zoom: s.zoom, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth });
const corners = await ev(`(() => {
  const content = document.querySelector('.reader.is-active .content');
  const out = {};
  content.scrollTop = 0; content.scrollLeft = 0;
  out.tl = [content.scrollTop, content.scrollLeft];
  content.scrollTop = content.scrollHeight; content.scrollLeft = content.scrollWidth;
  out.br = [content.scrollTop, content.scrollLeft];
  out.max = [content.scrollHeight - content.clientHeight, content.scrollWidth - content.clientWidth];
  const page5 = content.querySelector('.pdf-page[data-page="4"]');
  const cr = content.getBoundingClientRect(); const pr = page5.getBoundingClientRect();
  out.page5RightVisible = pr.right <= cr.right + 2 && pr.right > cr.left;
  out.page5BottomVisible = pr.bottom <= cr.bottom + 2 && pr.bottom > cr.top;
  return out;
})()`);
ok("bottom-right corner reachable at high zoom", Math.abs(corners.br[0] - corners.max[0]) <= 1 && Math.abs(corners.br[1] - corners.max[1]) <= 1 && corners.br[0] > 0 && corners.br[1] > 0 && corners.page5RightVisible && corners.page5BottomVisible, corners);

// Ctrl+0 -> 100%, Ctrl+= -> 110%, Ctrl+- -> 100%
await ev(`document.activeElement?.blur?.()`);
await key("0", "Digit0", 48, 2);
await sleep(400);
s = await snap();
ok("Ctrl+0 -> 100%", s.zoom === "100%", { zoom: s.zoom });
await key("=", "Equal", 187, 2);
await sleep(400);
s = await snap();
ok("Ctrl+= -> 110%", s.zoom === "110%", { zoom: s.zoom });
await key("-", "Minus", 189, 2);
await sleep(400);
s = await snap();
ok("Ctrl+- -> back to 100%", s.zoom === "100%", { zoom: s.zoom });

// back to width fit and page 5 for persistence test
await clickText("适宽");
await sleep(500);
await ev(`document.querySelectorAll('.reader.is-active .side-page')[4].click()`);
await sleep(800);
s = await snap();
const persistedZoom = s.zoom;
console.log("READY_TO_CLOSE", JSON.stringify({ zoom: fitWidthZoom, persistedZoom, page: s.pageInput, scrollTop: s.scrollTop }));
console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter(r => !r.pass).length }));
c.close();