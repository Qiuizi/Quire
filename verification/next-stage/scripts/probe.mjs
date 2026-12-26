import { connect } from "./cdp.mjs";
const c = await connect(9333);
console.log("TITLE", await c.evaluate("document.title"));
console.log("TEXT", (await c.evaluate("document.body.innerText")).slice(0, 1200));
console.log("PDFSTATS", JSON.stringify(await c.evaluate("window.__quirePdfStats ? window.__quirePdfStats() : null")));
await c.screenshot("D:/Qiuizi/project/Quire/verification/next-stage/logs/real-01-open-arg.png");
c.close();

