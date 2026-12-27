// Builds three self-contained reading-screen mockups (Readest-referenced) from the real lecture Markdown.
// Run: node design/rework-v3/src/build.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseLecture,
  metaHTML,
  sectionsHTML,
  inline,
  ICONS,
  spriteCSS,
  LECTURE_PATH,
} from "./content.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const doc = parseLecture(LECTURE_PATH);
const css = (name) => fs.readFileSync(path.join(root, "styles", name), "utf8");

const DOC_NAME = "数据结构 · 06 图的遍历.md";
const DOCS = [DOC_NAME, "期末复习提纲.pdf", "实验报告.docx"];

const shotScript = `<script>if(new URLSearchParams(location.search).get("shot")==="1")document.body.classList.add("shot");</script>`;

const WIN_CONTROLS = `<div class="win-controls" role="group" aria-label="窗口控制">
  <button class="win-btn" type="button" aria-label="最小化" title="最小化"><svg class="ic"><use href="#i-minus"/></svg></button>
  <button class="win-btn" type="button" aria-label="最大化" title="最大化"><svg class="ic"><use href="#i-max"/></svg></button>
  <button class="win-btn" type="button" aria-label="关闭" title="关闭"><svg class="ic"><use href="#i-close"/></svg></button>
</div>`;

function tocHTML({ activeId = "s01", idPrefix = "", root: withRoot = true, only = null } = {}) {
  const active = (id) => (id === activeId ? " active" : "");
  const out = [];
  if (withRoot) {
    out.push(`<a class="toc-root" href="#${idPrefix}doc-title" data-target="${idPrefix}doc-title">${inline(doc.title)}</a>`);
  }
  for (const sec of doc.outline) {
    if (only && !only.includes(sec.id)) continue;
    out.push(
      `<a class="toc-link${active(idPrefix + sec.id)}" href="#${idPrefix}${sec.id}" data-target="${idPrefix}${sec.id}"><span class="toc-num">${sec.num}</span> <span class="toc-text">${inline(sec.title)}</span></a>`
    );
    for (const ch of sec.children) {
      out.push(`<a class="toc-sub${active(idPrefix + ch.id)}" href="#${idPrefix}${ch.id}" data-target="${idPrefix}${ch.id}">${inline(ch.title)}</a>`);
    }
  }
  return out.join("\n");
}

function docHeader() {
  return `<header class="doc-head">
  ${metaHTML(doc, "doc-meta")}
  <h1 id="doc-title">${inline(doc.title)}</h1>
  <p class="lead">${inline(doc.lead)}</p>
</header>`;
}

const docMenu = (id) => `<div class="menu-card" id="${id}" hidden>
  ${DOCS.map(
    (name, i) => `<button class="menu-item" type="button">${i === 0 ? '<svg class="ic mi-check"><use href="#i-check"/></svg>' : '<span class="mi-check"></span>'}<span class="mi-name">${inline(name)}</span></button>`
  ).join("\n  ")}
  <div class="menu-sep"></div>
  <button class="menu-item" type="button"><span class="mi-check"></span><span class="mi-name">打开文件…</span><span class="mi-kbd">Ctrl+O</span></button>
</div>`;

const tocPop = (id, opts) => `<div class="toc-pop" id="${id}" hidden>
  <div class="toc-head">目录</div>
  <nav class="toc" aria-label="章节列表">
${tocHTML(opts)}
  </nav>
</div>`;

const settingsPop = (id) => `<div class="set-pop" id="${id}" hidden>
  <div class="set-row"><span class="set-label">字号</span>
    <div class="stepper"><button class="dec" type="button" aria-label="减小字号">A−</button><span class="val">17</span><button class="inc" type="button" aria-label="增大字号">A+</button></div>
  </div>
  <div class="set-row"><span class="set-label">主题</span>
    <div class="swatches">
      <button class="sw sw-def on" type="button" data-theme="default" title="默认" aria-label="默认主题"></button>
      <button class="sw sw-gray" type="button" data-theme="gray" title="灰" aria-label="灰色主题"></button>
      <button class="sw sw-sepia" type="button" data-theme="sepia" title="暖" aria-label="暖色主题"></button>
      <button class="sw sw-grass" type="button" data-theme="grass" title="草" aria-label="草色主题"></button>
    </div>
  </div>
</div>`;

const ticksHTML = (ids) => ids.map((id) => `<i class="tick" data-target="${id}"></i>`).join("");

/* 共享脚本：浮层开关、面板滚动/目录定位/进度、阅读设置 */
const HELPERS = `
  const $=(s,r=document)=>r.querySelector(s);
  const $$=(s,r=document)=>[...r.querySelectorAll(s)];
  const pops=[];
  function closeAll(){pops.forEach(p=>p.close());}
  function wirePop(btn,pop){
    const close=()=>{pop.hidden=true;btn.setAttribute("aria-expanded","false");};
    const open=()=>{closeAll();pop.hidden=false;btn.setAttribute("aria-expanded","true");};
    btn.addEventListener("click",e=>{e.stopPropagation();pop.hidden?open():close();});
    pop.addEventListener("click",e=>e.stopPropagation());
    pops.push({close,open});
    return {close,open};
  }
  document.addEventListener("click",closeAll);
  document.addEventListener("keydown",e=>{if(e.key==="Escape")closeAll();});
  function wireSettings(scope,pop){
    let size=17;
    const apply=()=>{scope.style.setProperty("--read-size",size+"px");pop.querySelector(".val").textContent=String(size);};
    pop.querySelector(".dec").addEventListener("click",()=>{size=Math.max(15,size-1);apply();});
    pop.querySelector(".inc").addEventListener("click",()=>{size=Math.min(19,size+1);apply();});
    pop.querySelectorAll(".sw").forEach(b=>b.addEventListener("click",()=>{
      pop.querySelectorAll(".sw").forEach(x=>x.classList.remove("on"));
      b.classList.add("on"); scope.dataset.theme=b.dataset.theme;
    }));
  }
  function makePane(o){
    const content=o.content;
    const heads=$$(".sec-title,.subhead",content);
    const secs=$$(".sec",content);
    const links=o.links;
    const total=o.total||secs.length;
    const offset=o.offset||0;
    const hasRoot=links.some(a=>a.dataset.target==="doc-title");
    const at=(el)=>el.getBoundingClientRect().top-content.getBoundingClientRect().top+content.scrollTop;
    const go=(id)=>{
      if(id==="doc-title"){content.scrollTo({top:0,behavior:"smooth"});return;}
      const el=document.getElementById(id); if(!el)return;
      content.scrollTo({top:Math.max(0,at(el)-28),behavior:"smooth"});
    };
    const setActive=(id)=>links.forEach(a=>a.classList.toggle("active",a.dataset.target===id));
    const setMeter=()=>{
      const top=content.scrollTop+120;
      let cur=secs[0];
      for(const s of secs){ if(at(s)<=top) cur=s; }
      const idx=secs.indexOf(cur);
      const label=cur.querySelector(".sec-num").textContent+" "+cur.querySelector(".sec-name").textContent;
      if(o.footSec) o.footSec.textContent=label;
      if(o.paneHead) o.paneHead.textContent=label;
      if(o.footPos) o.footPos.textContent=(offset+idx+1)+" / "+total;
      const max=content.scrollHeight-content.clientHeight;
      if(o.fill) o.fill.style.width=(max>0?Math.min(100,content.scrollTop/max*100):0)+"%";
    };
    const placeTicks=()=>{
      const max=content.scrollHeight-content.clientHeight;
      if(max<=0)return;
      (o.ticks||[]).forEach(t=>{
        const el=document.getElementById(t.dataset.target);
        if(el) t.style.left=Math.min(100,Math.max(0,(at(el)-28)/max*100))+"%";
      });
    };
    const spy=()=>{
      const limit=content.scrollTop+120;
      let cur=null;
      for(const h of heads){ if(at(h)<=limit) cur=h; }
      if(!cur){ setActive(hasRoot?"doc-title":secs[0].id); return; }
      setActive(cur.classList.contains("sec-title")?cur.closest(".sec").id:cur.id);
    };
    let ticking=false;
    content.addEventListener("scroll",()=>{if(ticking)return;ticking=true;requestAnimationFrame(()=>{ticking=false;setMeter();spy();});});
    links.forEach(a=>a.addEventListener("click",e=>{e.preventDefault();go(a.dataset.target);}));
    placeTicks(); setMeter(); spy();
    if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>{placeTicks();setMeter();spy();});
    return {go,setActive,setMeter,placeTicks,spy,content};
  }
`;

const page = ({ title, bar, body, script, extraCss }) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1320">
<title>${title}</title>
<style>
${css("base.css")}
${css(extraCss)}
${spriteCSS()}
</style>
</head>
<body>
${shotScript}
${ICONS}
<div class="review-bar">
  <div><strong>${bar.name}</strong><span class="review-kind">高保真可打开样稿 · 1320×860 · 非真实程序</span></div>
  <div class="review-note">${bar.note}</div>
</div>
<div class="stage" id="stage">
${body}
</div>
<script>
(function(){
${HELPERS}
${script}
})();
</script>
</body>
</html>`;

/* ─────────────────────────── 方案 A · 静读 ─────────────────────────── */
function buildQuiet() {
  const body = `<div class="app quiet" id="app">
  <header class="q-top">
    <button class="ibtn" type="button" aria-label="返回书库" title="返回书库"><svg class="ic"><use href="#i-back"/></svg></button>
    <span class="pop-anchor">
      <button class="doc-btn" id="docBtn" type="button" aria-haspopup="true" aria-expanded="false" title="切换文档">
        <span class="doc-name">${inline(DOC_NAME)}</span><svg class="ic"><use href="#i-chevron"/></svg>
      </button>
      ${docMenu("docMenu")}
    </span>
    <span class="q-spacer"></span>
    <div class="q-tools">
      <span class="pop-anchor">
        <button class="ibtn" id="tocBtn" type="button" aria-label="目录" aria-haspopup="true" aria-expanded="false" title="目录"><svg class="ic"><use href="#i-list"/></svg></button>
        ${tocPop("tocPop", {})}
      </span>
      <button class="ibtn" type="button" aria-label="查找" title="查找 (Ctrl+F)"><svg class="ic"><use href="#i-search"/></svg></button>
      <button class="ibtn" id="bmBtn" type="button" aria-label="书签" aria-pressed="false" title="书签 (Ctrl+B)"><svg class="ic"><use href="#i-bookmark"/></svg></button>
      <span class="pop-anchor">
        <button class="ibtn" id="setBtn" type="button" aria-label="阅读设置" aria-haspopup="true" aria-expanded="false" title="阅读设置"><svg class="ic"><use href="#i-sliders"/></svg></button>
        ${settingsPop("setPop")}
      </span>
    </div>
    ${WIN_CONTROLS}
  </header>
  <main class="pane q-pane">
    <span class="ribbon" aria-hidden="true"></span>
    <div class="content" id="content">
      <article class="page">
${docHeader()}
${sectionsHTML(doc)}
      </article>
    </div>
    <div class="pane-foot"><span class="foot-sec" id="footSec">01 沿着距离向外找</span><span class="foot-pos" id="footPos">1 / 3</span></div>
    <div class="pbar" id="pbar"><i class="fill" id="pfill"></i>${ticksHTML(["s02", "s03"])}</div>
  </main>
</div>`;

  const script = `
  const app=$("#app");
  makePane({content:$("#content"),links:$$("#tocPop a[data-target]"),footSec:$("#footSec"),footPos:$("#footPos"),fill:$("#pfill"),ticks:$$("#pbar .tick")});
  const toc=wirePop($("#tocBtn"),$("#tocPop"));
  $$("#tocPop a[data-target]").forEach(a=>a.addEventListener("click",()=>toc.close()));
  wirePop($("#docBtn"),$("#docMenu"));
  wirePop($("#setBtn"),$("#setPop"));
  wireSettings(app,$("#setPop"));
  const bmBtn=$("#bmBtn");
  bmBtn.addEventListener("click",()=>{const on=app.classList.toggle("bookmarked");bmBtn.setAttribute("aria-pressed",String(on));});
  $$("#docMenu .menu-item").forEach(b=>b.addEventListener("click",closeAll));
`;

  fs.writeFileSync(
    path.join(root, "quiet.html"),
    page({
      title: "方案 A · 静读 — Quire 视觉返工 v3",
      bar: { name: "方案 A · 静读", note: "可试：目录、书签、阅读设置、文档菜单；切换文档与查找为真实程序行为，本样稿只展示静帧" },
      body,
      script,
      extraCss: "quiet.css",
    })
  );
}

/* ─────────────────────────── 方案 B · 侧栏 ─────────────────────────── */
function buildSidebar() {
  const body = `<div class="app sb" id="app">
  <aside class="side" aria-label="目录、标注与书签">
    <div class="side-tools">
      <button class="ibtn sm" type="button" aria-label="查找" title="查找 (Ctrl+F)"><svg class="ic"><use href="#i-search"/></svg></button>
      <span class="pop-anchor">
        <button class="ibtn sm" id="menuBtn" type="button" aria-label="文档菜单" aria-haspopup="true" aria-expanded="false" title="文档菜单"><svg class="ic"><use href="#i-menu"/></svg></button>
        ${docMenu("docMenu")}
      </span>
      <button class="ibtn sm" id="pinBtn" type="button" aria-label="收起侧栏" title="收起侧栏"><svg class="ic"><use href="#i-pin"/></svg></button>
    </div>
    <div class="book">
      <span class="cover" aria-hidden="true"><svg class="ic"><use href="#i-file"/></svg></span>
      <div class="book-text">
        <div class="book-title">${inline(DOC_NAME)}</div>
        <div class="book-sub">Markdown · 共 ${doc.sections.length} 节</div>
      </div>
      <button class="ibtn sm" type="button" aria-label="文档信息" title="文档信息"><svg class="ic"><use href="#i-info"/></svg></button>
    </div>
    <div class="panels">
      <nav class="toc panel" data-panel="toc" aria-label="章节列表">
${tocHTML({})}
      </nav>
      <div class="panel" data-panel="notes" hidden><p class="panel-empty">还没有标注</p></div>
      <div class="panel" data-panel="marks" hidden><p class="panel-empty">还没有书签</p></div>
    </div>
    <div class="side-foot" role="tablist" aria-label="侧栏内容">
      <button class="ibtn on" type="button" role="tab" aria-selected="true" data-panel="toc" aria-label="目录" title="目录"><svg class="ic"><use href="#i-list"/></svg></button>
      <button class="ibtn" type="button" role="tab" aria-selected="false" data-panel="notes" aria-label="标注" title="标注"><svg class="ic"><use href="#i-pencil"/></svg></button>
      <button class="ibtn" type="button" role="tab" aria-selected="false" data-panel="marks" aria-label="书签" title="书签"><svg class="ic"><use href="#i-bookmark"/></svg></button>
    </div>
  </aside>
  <main class="pane">
    <div class="pane-head head-flush">
      <button class="ibtn sm side-open" id="sideOpen" type="button" aria-label="展开侧栏" title="展开侧栏"><svg class="ic"><use href="#i-panel-open"/></svg></button>
      <span class="pane-sec" id="paneSec">01 沿着距离向外找</span>
      <span class="pane-tools">
        <span class="pop-anchor">
          <button class="ibtn sm" id="setBtn" type="button" aria-label="阅读设置" aria-haspopup="true" aria-expanded="false" title="阅读设置"><svg class="ic"><use href="#i-sliders"/></svg></button>
          ${settingsPop("setPop")}
        </span>
        ${WIN_CONTROLS}
      </span>
    </div>
    <div class="content" id="content">
      <article class="page">
${docHeader()}
${sectionsHTML(doc)}
      </article>
    </div>
    <div class="pane-foot"><span class="foot-pos" id="footPos">1 / 3</span></div>
    <div class="pbar" id="pbar"><i class="fill" id="pfill"></i>${ticksHTML(["s02", "s03"])}</div>
  </main>
</div>`;

  const script = `
  const app=$("#app");
  makePane({content:$("#content"),links:$$(".side .toc a[data-target]"),paneHead:$("#paneSec"),footPos:$("#footPos"),fill:$("#pfill"),ticks:$$("#pbar .tick")});
  wirePop($("#menuBtn"),$("#docMenu"));
  wirePop($("#setBtn"),$("#setPop"));
  wireSettings(app,$("#setPop"));
  $$("#docMenu .menu-item").forEach(b=>b.addEventListener("click",closeAll));
  const tabs=$$(".side-foot .ibtn"), panels=$$(".side .panel");
  tabs.forEach(t=>t.addEventListener("click",()=>{
    tabs.forEach(x=>{const on=x===t;x.classList.toggle("on",on);x.setAttribute("aria-selected",String(on));});
    panels.forEach(p=>{p.hidden=p.dataset.panel!==t.dataset.panel;});
  }));
  const pin=$("#pinBtn"), sideOpen=$("#sideOpen");
  const setSide=(open)=>{
    app.classList.toggle("collapsed",!open);
    pin.setAttribute("aria-label",open?"收起侧栏":"展开侧栏");
    if(!open) sideOpen.focus();
  };
  pin.addEventListener("click",()=>setSide(false));
  sideOpen.addEventListener("click",()=>setSide(true));
`;

  fs.writeFileSync(
    path.join(root, "sidebar.html"),
    page({
      title: "方案 B · 侧栏 — Quire 视觉返工 v3",
      bar: { name: "方案 B · 侧栏", note: "可试：目录定位、侧栏三页签、收起侧栏、阅读设置、文档菜单；切换文档与查找为真实程序行为" },
      body,
      script,
      extraCss: "sidebar.css",
    })
  );
}

/* ─────────────────────────── 方案 C · 对照 ─────────────────────────── */
function buildParallel() {
  const body = `<div class="app par" id="app">
  <section class="pane left" id="paneL">
    <div class="pane-head">
      <span class="pop-anchor src-anchor">
        <button class="src-btn" id="srcBtn" type="button" aria-haspopup="true" aria-expanded="false" title="切换文档">
          <span class="src-name">${inline(DOC_NAME)}</span><svg class="ic"><use href="#i-chevron"/></svg>
        </button>
        ${docMenu("docMenu")}
      </span>
      <span class="pane-sec" id="paneSecL">01 沿着距离向外找</span>
      <span class="pane-tools">
        <span class="pop-anchor">
          <button class="ibtn sm" id="tocBtnL" type="button" aria-label="目录" aria-haspopup="true" aria-expanded="false" title="目录"><svg class="ic"><use href="#i-list"/></svg></button>
          ${tocPop("tocPopL", {})}
        </span>
        <span class="pop-anchor">
          <button class="ibtn sm" id="setBtnL" type="button" aria-label="阅读设置" aria-haspopup="true" aria-expanded="false" title="阅读设置"><svg class="ic"><use href="#i-sliders"/></svg></button>
          ${settingsPop("setPopL")}
        </span>
      </span>
    </div>
    <div class="content" id="contentL">
      <article class="page">
${docHeader()}
${sectionsHTML(doc)}
      </article>
    </div>
    <div class="pane-foot"><span class="foot-pos" id="footPosL">1 / 3</span></div>
    <div class="pbar" id="pbarL"><i class="fill" id="pfillL"></i>${ticksHTML(["s02", "s03"])}</div>
  </section>
  <div class="divider" id="divider" role="separator" aria-orientation="vertical" aria-label="调整两栏宽度" aria-valuemin="20" aria-valuemax="80" aria-valuenow="56" tabindex="0"><i class="grip"></i></div>
  <section class="pane right" id="paneR">
    <div class="pane-head head-flush">
      <span class="src-tag">对照</span>
      <span class="pane-sec" id="paneSecR">02 沿着一条路走到底</span>
      <span class="pane-tools">
        <span class="pop-anchor">
          <button class="ibtn sm" id="tocBtnR" type="button" aria-label="目录" aria-haspopup="true" aria-expanded="false" title="目录"><svg class="ic"><use href="#i-list"/></svg></button>
          ${tocPop("tocPopR", { idPrefix: "r-", root: false, only: ["s02"], activeId: "r-s02" })}
        </span>
        <span class="pop-anchor">
          <button class="ibtn sm" id="setBtnR" type="button" aria-label="阅读设置" aria-haspopup="true" aria-expanded="false" title="阅读设置"><svg class="ic"><use href="#i-sliders"/></svg></button>
          ${settingsPop("setPopR")}
        </span>
        ${WIN_CONTROLS}
      </span>
    </div>
    <div class="content" id="contentR">
      <article class="page">
${sectionsHTML(doc, { idPrefix: "r-", only: ["s02"] })}
      </article>
    </div>
    <div class="pane-foot"><span class="foot-pos" id="footPosR">2 / 3</span></div>
    <div class="pbar" id="pbarR"><i class="fill" id="pfillR"></i></div>
  </section>
</div>`;

  const script = `
  const app=$("#app");
  makePane({content:$("#contentL"),links:$$("#tocPopL a[data-target]"),paneHead:$("#paneSecL"),footPos:$("#footPosL"),fill:$("#pfillL"),ticks:$$("#pbarL .tick")});
  makePane({content:$("#contentR"),links:$$("#tocPopR a[data-target]"),paneHead:$("#paneSecR"),footPos:$("#footPosR"),fill:$("#pfillR"),total:${doc.sections.length},offset:1});
  const tocL=wirePop($("#tocBtnL"),$("#tocPopL")), tocR=wirePop($("#tocBtnR"),$("#tocPopR"));
  $$("#tocPopL a[data-target]").forEach(a=>a.addEventListener("click",()=>tocL.close()));
  $$("#tocPopR a[data-target]").forEach(a=>a.addEventListener("click",()=>tocR.close()));
  wirePop($("#srcBtn"),$("#docMenu"));
  wirePop($("#setBtnL"),$("#setPopL")); wireSettings($("#paneL"),$("#setPopL"));
  wirePop($("#setBtnR"),$("#setPopR")); wireSettings($("#paneR"),$("#setPopR"));
  $$("#docMenu .menu-item").forEach(b=>b.addEventListener("click",closeAll));
  const divider=$("#divider");
  const setSplit=(p)=>{
    const v=Math.min(80,Math.max(20,p));
    app.style.setProperty("--split",v+"%");
    divider.setAttribute("aria-valuenow",String(Math.round(v)));
  };
  let dragging=false;
  divider.addEventListener("pointerdown",e=>{dragging=true;try{divider.setPointerCapture(e.pointerId);}catch(_){}document.body.style.userSelect="none";});
  divider.addEventListener("pointermove",e=>{
    if(!dragging)return;
    const r=app.getBoundingClientRect();
    setSplit((e.clientX-r.left)/r.width*100);
  });
  const endDrag=()=>{dragging=false;document.body.style.userSelect="";};
  divider.addEventListener("pointerup",endDrag);
  divider.addEventListener("pointercancel",endDrag);
  divider.addEventListener("keydown",e=>{
    const cur=parseFloat(app.style.getPropertyValue("--split"))||56;
    if(e.key==="ArrowLeft"){setSplit(cur-2);e.preventDefault();}
    if(e.key==="ArrowRight"){setSplit(cur+2);e.preventDefault();}
  });
`;

  fs.writeFileSync(
    path.join(root, "parallel.html"),
    page({
      title: "方案 C · 对照 — Quire 视觉返工 v3",
      bar: { name: "方案 C · 对照", note: "可试：拖动中缝分隔条（20%–80%）、两栏各自目录与阅读设置；切换文档为真实程序行为" },
      body,
      script,
      extraCss: "parallel.css",
    })
  );
}

buildQuiet();
buildSidebar();
buildParallel();
console.log("Built quiet.html, sidebar.html, parallel.html from", LECTURE_PATH);
console.log("Title:", doc.title, "| sections:", doc.sections.length, "| outline items:", doc.outline.length);
