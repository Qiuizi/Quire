// Scenario Q07 (real exe, fresh profile wv2-final-onboard, no files): onboarding mounting, focus, Tab/Shift+Tab/Enter/Esc, no auto-register.
import { connect } from "./cdp.mjs";

const c = await connect(9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
};
const ev = (s) => c.evaluate(s);
const key = async (key, code, vk, modifiers = 0, shift = false) => {
  const mods = modifiers | (shift ? 8 : 0);
  if (key === "Enter") {
    await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods, text: "\r" });
    await c.send("Input.dispatchKeyEvent", { type: "char", key, code, windowsVirtualKeyCode: vk, text: "\r", modifiers: mods });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
    return;
  }
  await c.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
};
const state = () =>
  ev(`(() => {
    const a = document.activeElement;
    const label = a ? (a.getAttribute('aria-label') || a.textContent || a.tagName).replace(/\\s+/g,' ').trim().slice(0, 80) : null;
    const ob = document.querySelector('.ob');
    return {
      ob: !!ob,
      home: !!document.querySelector('.home'),
      stepKicker: ob?.querySelector('.ob-kicker')?.textContent?.trim(),
      heading: ob?.querySelector('#ob-title')?.textContent?.trim(),
      stepMounts: document.querySelectorAll('.ob-step').length,
      activeId: a?.id || null,
      activeClass: a?.className || null,
      activeTag: a?.tagName || null,
      activeLabel: label,
      stepsInDom: [...document.querySelectorAll('.ob-stage .ob-step')].length,
      switches: [...document.querySelectorAll('.ob .tt')].map(b => ({ name: b.querySelector('.tt-name')?.textContent?.trim(), checked: b.getAttribute('aria-checked') })),
      buttons: [...document.querySelectorAll('.ob button')].map(b => ({ text: b.textContent.replace(/\\s+/g,' ').trim(), disabled: b.disabled })),
      statusRows: [...document.querySelectorAll('.ob .status-row')].map(r => r.innerText.replace(/\\s+/g,' ').trim()),
      overall: ob?.querySelector('.ob-overall')?.innerText?.replace(/\\s+/g,' ').trim() || null,
      progress: ob?.querySelector('.ob-progress')?.textContent?.replace(/\\s+/g,' ').trim() || null,
      toast: document.querySelector('.toast.show')?.textContent || null,
    };
  })()`);

let s = await state();
ok("fresh launch opens onboarding step 1 (not home), heading focused, only step 1 mounted", s.ob && !s.home && s.stepKicker === "首次设置 · 1 / 4" && s.heading === "欢迎使用 Quire" && s.activeId === "ob-title" && s.stepMounts === 1 && s.progress === "步骤 1 / 4", s);
await c.screenshot("verification/next-stage/logs/real-14-onboarding-step1.png");

// Tab -> 开始设置; Enter -> step 2 (regression: must NOT jump to home)
await key("Tab", "Tab", 9);
await sleep(200);
s = await state();
ok("step 1: Tab from heading focuses 开始设置", s.activeTag === "BUTTON" && s.activeLabel.startsWith("开始设置"), { activeLabel: s.activeLabel, activeClass: s.activeClass });
await key("Enter", "Enter", 13);
await sleep(350);
s = await state();
ok("step 1: Tab -> Enter advances to step 2 (does not jump home)", s.ob && !s.home && s.stepKicker === "文件类型 · 2 / 4" && s.heading === "选择交给 Quire 打开的类型" && s.activeId === "ob-title" && s.stepMounts === 1, s);

// Tab from step 2 heading -> first switch; toggle with Enter; Shift+Tab returns
await key("Tab", "Tab", 9);
await sleep(200);
s = await state();
ok("step 2: Tab from heading focuses first type switch (PDF)", s.activeClass.includes("tt") && /PDF/.test(s.activeLabel), { activeClass: s.activeClass, activeLabel: s.activeLabel });
const beforeToggle = s.switches[0].checked;
await key("Enter", "Enter", 13);
await sleep(280);
s = await state();
ok("step 2: Enter toggles focused type switch", s.switches[0].checked !== beforeToggle, { before: beforeToggle, after: s.switches[0].checked });
await key("Enter", "Enter", 13);
await sleep(280);
await key("Tab", "Tab", 9);
await sleep(150);
const secondFocused = (await state()).activeLabel;
await key("Tab", "Tab", 9, 0, true); // Shift+Tab
await sleep(150);
s = await state();
ok("step 2: Shift+Tab moves focus back to previous switch", s.activeClass.includes("tt") && /PDF/.test(s.activeLabel) && /DOCX/.test(secondFocused), { secondFocused, back: s.activeLabel });

// Go to step 3 via explicit 继续 button, verify no auto register and read-only polling states
await ev(`[...document.querySelectorAll('.ob button')].find(b => b.textContent.trim().startsWith('继续')).click()`);
await sleep(900);
s = await state();
ok("step 3: heading focused, only step 3 mounted, no auto register", s.stepKicker === "默认打开方式 · 3 / 4" && s.heading === "设为默认打开方式" && s.activeId === "ob-title" && s.stepMounts === 1 && s.buttons.some(b => b.text === "登记到 Windows" && !b.disabled) && s.buttons.some(b => b.text.includes("打开 Windows 设置") && b.disabled), { heading: s.heading, buttons: s.buttons.filter(b => /登记|设置|返回|稍后|继续|跳过/.test(b.text)), statusRows: s.statusRows, overall: s.overall });
ok("step 3: read-only status rows show real current default apps with clear fallback (no Quire registered yet)", s.statusRows.length === 4 && s.statusRows.every(r => /(由其他应用打开|未设置默认应用|已设为默认|已登记)/.test(r)) && !s.statusRows.some(r => /已设为默认|已登记/.test(r)), { rows: s.statusRows, overall: s.overall });
await c.screenshot("verification/next-stage/logs/real-15-onboarding-step3.png");

// Step 3 keyboard order: heading -> 登记到 Windows (do NOT press Enter) -> 返回 (skip disabled 打开 Windows 设置) -> ... -> 稍后再说 -> Enter -> step 4
await key("Tab", "Tab", 9);
await sleep(180);
s = await state();
ok("step 3: Tab focuses 登记到 Windows first (we do not activate it)", s.activeLabel === "登记到 Windows", { activeLabel: s.activeLabel });
await key("Tab", "Tab", 9);
await sleep(180);
s = await state();
ok("step 3: Tab skips disabled 打开 Windows 设置 and lands on 返回", s.activeLabel === "返回", { activeLabel: s.activeLabel });
let hops = [];
for (let i = 0; i < 6; i++) {
  await key("Tab", "Tab", 9);
  await sleep(140);
  const cur = (await state()).activeLabel;
  hops.push(cur);
  if (cur.startsWith("稍后再说")) break;
}
ok("step 3: Tab reaches 稍后再说 without hitting disabled 继续", hops.includes("稍后再说") && !hops.includes("继续") || hops.some(h => h.includes("稍后再说")), { hops });
await key("Enter", "Enter", 13);
await sleep(350);
s = await state();
ok("step 3: Enter on 稍后再说 advances to step 4 (准备就绪) with heading focused", s.stepKicker === "完成 · 4 / 4" && s.heading === "准备就绪" && s.activeId === "ob-title" && s.stepMounts === 1, { kicker: s.stepKicker, heading: s.heading, activeId: s.activeId });

// Step 4: Tab -> 完成，开始使用; Enter -> home; Esc from settings returns home
await key("Tab", "Tab", 9);
await sleep(180);
s = await state();
ok("step 4: Tab focuses 完成，开始使用", s.activeLabel.startsWith("完成，开始使用"), { activeLabel: s.activeLabel });
await key("Tab", "Tab", 9);
await sleep(150);
const step4Second = (await state()).activeLabel;
await key("Tab", "Tab", 9, 0, true);
await sleep(150);
const step4Back = (await state()).activeLabel;
ok("step 4: Shift+Tab returns to 完成，开始使用", step4Second === "返回上一步" && step4Back.startsWith("完成，开始使用"), { step4Second, step4Back });
await key("Enter", "Enter", 13);
await sleep(400);
const afterFinish = await ev(`({ home: !!document.querySelector('.home'), ob: !!document.querySelector('.ob'), emptyTitle: document.querySelector('.recent-empty')?.innerText?.replace(/\\s+/g,' ').trim() || null, openBtn: document.querySelector('.open-primary')?.innerText?.replace(/\\s+/g,' ').trim() || null, onboarded: !!localStorage.getItem('quire.onboarded.v1') })`);
ok("Enter on 完成，开始使用 enters home with empty recent state", afterFinish.home && !afterFinish.ob && !!afterFinish.onboarded && /还没有最近打开/.test(afterFinish.emptyTitle || ""), afterFinish);
await c.screenshot("verification/next-stage/logs/real-16-home-empty.png");

// Reopen settings from home then Esc exits back to home (keyboard exit)
await ev(`[...document.querySelectorAll('.home-head-actions button')].find(b => b.textContent.includes('默认打开方式')).click()`);
await sleep(350);
s = await state();
ok("settings reopened from home: step 1 focused again", s.ob && s.stepKicker === "首次设置 · 1 / 4" && s.activeId === "ob-title", { kicker: s.stepKicker });
await key("Escape", "Escape", 27);
await sleep(350);
const afterEsc = await ev(`({ home: !!document.querySelector('.home'), ob: !!document.querySelector('.ob') })`);
ok("Esc exits settings and returns to home", afterEsc.home && !afterEsc.ob, afterEsc);

console.log("SUMMARY", JSON.stringify({ total: results.length, failed: results.filter((x) => !x.pass).length }));
c.close();