// Builds three self-contained HTML reading-screen mockups from the real lecture Markdown.
// Run: node design/rework-v2/src/build.mjs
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

const shotScript = `<script>if(new URLSearchParams(location.search).get("shot")==="1")document.body.classList.add("shot");</script>`;

const WIN_CONTROLS = `<div class="win-controls" role="group" aria-label="窗口控制">
  <button class="win-btn" type="button" aria-label="最小化" title="最小化"><svg class="ic"><use href="#i-minus"/></svg></button>
  <button class="win-btn" type="button" aria-label="最大化" title="最大化"><svg class="ic"><use href="#i-max"/></svg></button>
  <button class="win-btn" type="button" aria-label="关闭" title="关闭"><svg class="ic"><use href="#i-close"/></svg></button>
</div>`;

function tocHTML(activeId = "s01") {
  const active = (id) => (id === activeId ? " active" : "");
  const out = [];
  out.push(`<a class="toc-root" href="#doc-title" data-target="doc-title">${inline(doc.title)}</a>`);
  for (const sec of doc.outline) {
    out.push(
      `<a class="toc-link${active(sec.id)}" href="#${sec.id}" data-target="${sec.id}"><span class="toc-num">${sec.num}</span><span class="toc-text">${inline(sec.title)}</span></a>`
    );
    for (const ch of sec.children) {
      out.push(`<a class="toc-sub${active(ch.id)}" href="#${ch.id}" data-target="${ch.id}">${inline(ch.title)}</a>`);
    }
  }
  return out.join("\n");
}

function treeHTML(activeId = "s01") {
  const active = (id) => (id === activeId ? " active" : "");
  const out = [`<nav class="tree" aria-label="当前文档目录">`];
  for (const sec of doc.outline) {
    out.push(
      `<a class="tree-item${active(sec.id)}" href="#${sec.id}" data-target="${sec.id}"><span class="t-num">${sec.num}</span><span>${inline(sec.title)}</span></a>`
    );
    for (const ch of sec.children) {
      out.push(`<a class="tree-item sub${active(ch.id)}" href="#${ch.id}" data-target="${ch.id}">${inline(ch.title)}</a>`);
    }
  }
  out.push(`</nav>`);
  return out.join("\n");
}

function docHeader() {
  return `<header class="doc-head">
  ${metaHTML(doc, "doc-meta")}
  <h1 id="doc-title">${inline(doc.title)}</h1>
  <p class="lead">${inline(doc.lead)}</p>
</header>`;
}

const fileIcon = (kind) => `<span class="ficon f-${kind}" aria-hidden="true"><svg class="ic"><use href="#i-file"/></svg></span>`;

/* ─────────────────────────── 方向一 · 浅色桌面阅读器 ─────────────────────────── */
function buildLightDesktop() {
  const tabs = [
    ["数据结构 · 06 图的遍历.md", "md", true],
    ["期末复习提纲.pdf", "pdf", false],
    ["实验报告.docx", "docx", false],
  ];
  const tabsHTML = tabs
    .map(
      ([name, kind, active]) => `<div class="tab${active ? " active" : ""}" role="tab" aria-selected="${active}">
      ${fileIcon(kind)}
      <span class="tab-name">${inline(name)}</span>
      <button class="tab-close" type="button" aria-label="关闭标签页" title="关闭 (Ctrl+W)"><svg class="ic"><use href="#i-close"/></svg></button>
    </div>`
    )
    .join("\n    ");

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1320">
<title>方向一 · 浅色桌面阅读器 — Quire 视觉返工样稿</title>
<style>
${css("review.css")}
${css("light-desktop.css")}
${spriteCSS()}
</style>
</head>
<body>
${shotScript}
${ICONS}
<div class="review-bar">
  <div><strong>方向一 · 浅色桌面阅读器</strong><span class="review-kind">高保真可打开样稿 · 1320×860 · 非真实程序</span></div>
  <div class="review-note">可试：目录定位、目录开关、字号 A− / A+；标签切换、查找、打开文件为真实程序行为，本样稿仅展示静帧</div>
</div>
<div class="stage" id="stage">
  <div class="app">
    <header class="titlebar">
      <div class="brand"><span class="brand-mark"><svg class="ic"><use href="#i-brand"/></svg></span><span class="brand-word">Quire</span></div>
      <div class="tabs" role="tablist" aria-label="已打开的文档">
    ${tabsHTML}
      </div>
      <button class="tab-add" type="button" aria-label="打开文件" title="打开文件 (Ctrl+O)"><svg class="ic"><use href="#i-plus"/></svg></button>
      <div class="titlebar-space"></div>
      ${WIN_CONTROLS}
    </header>
    <div class="toolbar">
      <div class="tool-left">
        <button class="tool-btn" id="toggleToc" type="button" aria-label="目录开关" aria-expanded="true" title="显示或隐藏目录"><svg class="ic"><use href="#i-sidebar"/></svg><span>目录</span></button>
        <span class="tool-sep" aria-hidden="true"></span>
        <button class="tool-btn" type="button" title="查找 (Ctrl+F)"><svg class="ic"><use href="#i-search"/></svg><span>查找</span></button>
      </div>
      <div class="tool-right">
        <div class="font-group" role="group" aria-label="字号">
          <button class="font-btn" id="fontDec" type="button" aria-label="减小字号" title="减小字号"><span class="a">A</span><span class="op">−</span></button>
          <button class="font-btn" id="fontInc" type="button" aria-label="增大字号" title="增大字号"><span class="a">A</span><span class="op">+</span></button>
        </div>
        <span class="tool-sep" aria-hidden="true"></span>
        <button class="tool-btn" type="button" title="打开文件 (Ctrl+O)"><svg class="ic"><use href="#i-open"/></svg><span>打开</span></button>
        <button class="icon-btn" type="button" aria-label="更多操作" title="更多操作"><svg class="ic"><use href="#i-more"/></svg></button>
      </div>
    </div>
    <div class="workspace">
      <aside class="sidebar" aria-label="文档目录">
        <div class="side-head"><span class="side-label">目录</span><button class="side-mini" id="sideClose" type="button" aria-label="收起目录" title="收起目录"><svg class="ic"><use href="#i-panel-close"/></svg></button></div>
        <nav class="toc" aria-label="章节列表">
${tocHTML("s01")}
        </nav>
      </aside>
      <main class="main">
        <div class="content" id="content">
          <article class="page">
${docHeader()}
${sectionsHTML(doc)}
          </article>
        </div>
      </main>
    </div>
  </div>
</div>
<script>
(function(){
  const stage=document.getElementById("stage");
  const content=document.getElementById("content");
  const links=[...document.querySelectorAll(".toc a[data-target]")];
  const spyHeads=[...document.querySelectorAll(".sec-title, .subhead")];
  const toggleBtn=document.getElementById("toggleToc");
  const setActive=(id)=>links.forEach(a=>a.classList.toggle("active", a.dataset.target===id));
  const go=(id)=>{
    if(id==="doc-title"){ content.scrollTo({top:0, behavior:"smooth"}); return; }
    const el=document.getElementById(id); if(!el)return;
    const y=el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 36;
    content.scrollTo({top:Math.max(0, y), behavior:"smooth"});
  };
  const setToc=(open)=>{ stage.classList.toggle("toc-collapsed", !open); toggleBtn.setAttribute("aria-expanded", String(open)); };
  links.forEach(a=>a.addEventListener("click",e=>{e.preventDefault(); setActive(a.dataset.target); go(a.dataset.target);}));
  toggleBtn.addEventListener("click",()=>setToc(stage.classList.contains("toc-collapsed")));
  document.getElementById("sideClose").addEventListener("click",()=>{setToc(false); toggleBtn.focus();});
  let size=17;
  const applySize=()=>stage.style.setProperty("--read-size", size+"px");
  document.getElementById("fontDec").addEventListener("click",()=>{size=Math.max(15,size-1);applySize();});
  document.getElementById("fontInc").addEventListener("click",()=>{size=Math.min(19,size+1);applySize();});
  let ticking=false;
  content.addEventListener("scroll",()=>{
    if(ticking)return; ticking=true;
    requestAnimationFrame(()=>{
      ticking=false;
      if(content.scrollTop < 4){ setActive("doc-title"); return; }
      const limit=content.scrollTop+70;
      const contentBox=content.getBoundingClientRect();
      let cur=null;
      for(const h of spyHeads){
        const y=h.getBoundingClientRect().top - contentBox.top + content.scrollTop;
        if(y<=limit) cur=h;
      }
      if(cur){
        const id=cur.classList.contains("sec-title") ? cur.closest(".sec")?.id : cur.id;
        if(id) setActive(id);
      }
    });
  });
})();
</script>
</body>
</html>`;
  fs.writeFileSync(path.join(root, "light-desktop.html"), html);
}

/* ─────────────────────────── 方向二 · 长文阅读模式 ─────────────────────────── */
function buildLongform() {
  const docPop = `<div class="doc-pop" id="docPop" role="dialog" aria-label="已打开文档" inert>
    <div class="doc-pop-head">已打开文档</div>
    <button class="doc-option active" type="button" aria-current="true">
      ${fileIcon("md")}
      <span class="doc-info"><span class="doc-name">数据结构 · 06 图的遍历.md</span><span class="doc-sub">Markdown · 正在读第一节</span></span>
      <span class="doc-where">阅读中</span>
    </button>
    <button class="doc-option" type="button">
      ${fileIcon("pdf")}
      <span class="doc-info"><span class="doc-name">期末复习提纲.pdf</span><span class="doc-sub">PDF 文档</span></span>
      <span class="doc-where">第 5 页</span>
    </button>
    <button class="doc-option" type="button">
      ${fileIcon("docx")}
      <span class="doc-info"><span class="doc-name">实验报告.docx</span><span class="doc-sub">Word 文档</span></span>
      <span class="doc-where">第 2 页</span>
    </button>
  </div>`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1320">
<title>方向二 · 长文阅读模式 — Quire 视觉返工样稿</title>
<style>
${css("review.css")}
${css("longform.css")}
${spriteCSS()}
</style>
</head>
<body>
${shotScript}
${ICONS}
<div class="review-bar">
  <div><strong>方向二 · 长文阅读模式</strong><span class="review-kind">高保真可打开样稿 · 1320×860 · 非真实程序</span></div>
  <div class="review-note">可试：目录抽屉、目录定位；文档切换面板可展开预览（不切换正文）；查找、切换文档为真实程序行为</div>
</div>
<div class="stage" id="stage">
  <div class="app">
    <header class="topbar">
      <div class="brand"><span class="brand-mark"><svg class="ic"><use href="#i-brand"/></svg></span><span class="brand-word">Quire</span></div>
      <div class="meter-cluster" title="当前章节与阅读进度" aria-live="polite">
        <span class="meter-chapter"><span class="meter-num" id="meterNum">01</span><span id="meterName">沿着距离向外找</span></span>
        <span class="meter-sep" aria-hidden="true"></span>
        <span class="meter-bars" id="meterBars" aria-label="共 3 节，当前第 1 节"><i class="on"></i><i></i><i></i></span>
      </div>
      <div class="top-actions">
        <button class="top-btn" id="tocToggle" type="button" aria-label="打开目录" aria-expanded="false" title="目录 (Ctrl+B)"><svg class="ic"><use href="#i-sidebar"/></svg><span>目录</span></button>
        <button class="top-btn" type="button" title="查找 (Ctrl+F)"><svg class="ic"><use href="#i-search"/></svg><span>查找</span></button>
        <button class="top-btn" id="docToggle" type="button" aria-label="切换文档" aria-expanded="false" aria-controls="docPop" title="切换文档 (Ctrl+Tab)"><svg class="ic"><use href="#i-docs"/></svg><span>文档</span></button>
      </div>
      ${WIN_CONTROLS}
    </header>
    <div class="scrim" id="scrim"></div>
    <aside class="toc-drawer" id="tocDrawer" aria-label="文档目录" inert>
      <div class="toc-head"><span>目录</span><button class="toc-close" id="tocClose" type="button" aria-label="关闭目录" title="关闭 (Esc)"><svg class="ic"><use href="#i-close"/></svg></button></div>
      <nav class="drawer-toc" aria-label="章节列表">
${tocHTML("s01")}
      </nav>
    </aside>
    ${docPop}
    <main class="content" id="content">
      <article class="page">
${docHeader()}
${sectionsHTML(doc)}
      </article>
    </main>
  </div>
</div>
<script>
(function(){
  const stage=document.getElementById("stage");
  const content=document.getElementById("content");
  const drawer=document.getElementById("tocDrawer");
  const docPop=document.getElementById("docPop");
  const links=[...document.querySelectorAll(".drawer-toc a[data-target]")];
  const secs=[...document.querySelectorAll(".sec")];
  const heads=[...document.querySelectorAll(".sec-title, .subhead")];
  const meterNum=document.getElementById("meterNum");
  const meterName=document.getElementById("meterName");
  const bars=[...document.querySelectorAll("#meterBars i")];
  const meterBars=document.getElementById("meterBars");
  const tocToggle=document.getElementById("tocToggle");
  const docToggle=document.getElementById("docToggle");
  const tocClose=document.getElementById("tocClose");
  const setActive=(id)=>links.forEach(a=>a.classList.toggle("active", a.dataset.target===id));
  const go=(id)=>{
    if(id==="doc-title"){ content.scrollTo({top:0, behavior:"smooth"}); return; }
    const el=document.getElementById(id); if(!el)return;
    const y=el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 30;
    content.scrollTo({top:Math.max(0, y), behavior:"smooth"});
  };
  const setToc=(open)=>{
    const hadFocus=drawer.contains(document.activeElement);
    stage.classList.toggle("toc-open",open);
    tocToggle.setAttribute("aria-expanded",String(open));
    drawer.inert=!open;
    if(open) setTimeout(()=>tocClose.focus(),160);
    else if(hadFocus) tocToggle.focus();
  };
  const setDoc=(open)=>{
    const hadFocus=docPop.contains(document.activeElement);
    stage.classList.toggle("doc-open",open);
    docToggle.setAttribute("aria-expanded",String(open));
    docPop.inert=!open;
    if(open) setTimeout(()=>docPop.querySelector(".doc-option")?.focus(),80);
    else if(hadFocus) docToggle.focus();
  };
  drawer.inert=true; docPop.inert=true;
  tocToggle.addEventListener("click",()=>setToc(!stage.classList.contains("toc-open")));
  tocClose.addEventListener("click",()=>setToc(false));
  document.getElementById("scrim").addEventListener("click",()=>setToc(false));
  docToggle.addEventListener("click",e=>{e.stopPropagation(); setDoc(!stage.classList.contains("doc-open"));});
  document.querySelectorAll(".doc-option").forEach(b=>b.addEventListener("click",()=>setDoc(false)));
  document.addEventListener("pointerdown",e=>{ if(stage.classList.contains("doc-open") && !e.target.closest(".doc-pop") && !e.target.closest("#docToggle")) setDoc(false); });
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"){ if(stage.classList.contains("toc-open")) setToc(false); else if(stage.classList.contains("doc-open")) setDoc(false); }
    if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="b"){ e.preventDefault(); setToc(!stage.classList.contains("toc-open")); }
  });
  const setMeter=(secEl)=>{
    if(!secEl) return;
    const num=secEl.querySelector(".sec-num")?.textContent||"";
    const name=secEl.querySelector(".sec-name")?.textContent||"";
    meterNum.textContent=num; meterName.textContent=name;
    const idx=secs.indexOf(secEl);
    bars.forEach((b,i)=>b.classList.toggle("on", i<=idx));
    meterBars.setAttribute("aria-label", "共 3 节，当前第 "+(idx+1)+" 节");
  };
  links.forEach(a=>a.addEventListener("click",e=>{
    e.preventDefault(); const id=a.dataset.target; setActive(id);
    if(id==="doc-title") setMeter(secs[0]);
    else setMeter(document.getElementById(id)?.closest(".sec")||secs[0]);
    go(id); setToc(false);
  }));
  const spy=()=>{
    const contentBox=content.getBoundingClientRect();
    const at=(el)=>el.getBoundingClientRect().top - contentBox.top + content.scrollTop;
    const top=content.scrollTop+126;
    let curSec=secs[0];
    for(const s of secs){ if(at(s)<=top) curSec=s; }
    setMeter(curSec);
    if(content.scrollTop<4){ setActive("doc-title"); return; }
    const limit=content.scrollTop+128;
    let curHead=null;
    for(const h of heads){ if(at(h)<=limit) curHead=h; }
    if(curHead){
      const id=curHead.classList.contains("sec-title") ? curHead.closest(".sec")?.id : curHead.id;
      if(id) setActive(id);
    }
  };
  let ticking=false;
  content.addEventListener("scroll",()=>{ if(ticking)return; ticking=true; requestAnimationFrame(()=>{ticking=false; spy();}); });
  if(content.scrollTop>0) spy();
})();
</script>
</body>
</html>`;
  fs.writeFileSync(path.join(root, "longform.html"), html);
}

/* ─────────────────────────── 方向三 · 多文档切换模式 ─────────────────────────── */
function buildMultiDoc() {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1320">
<title>方向三 · 多文档切换模式 — Quire 视觉返工样稿</title>
<style>
${css("review.css")}
${css("multi-doc.css")}
${spriteCSS()}
</style>
</head>
<body>
${shotScript}
${ICONS}
<div class="review-bar">
  <div><strong>方向三 · 多文档切换模式</strong><span class="review-kind">高保真可打开样稿 · 1320×860 · 非真实程序</span></div>
  <div class="review-note">可试：目录定位、侧栏收起 / 展开；文件切换、查找、打开文件为真实程序行为，本样稿仅展开当前 Markdown 文档</div>
</div>
<div class="stage" id="stage">
  <div class="app">
    <aside class="rail" aria-label="已打开文档与当前文档目录">
      <div class="rail-head">
        <div class="brand"><span class="brand-mark"><svg class="ic"><use href="#i-brand"/></svg></span><span class="brand-word">Quire</span></div>
        <button class="rail-collapse" id="railToggle" type="button" aria-label="收起侧栏" title="收起侧栏"><svg class="ic"><use href="#i-panel-close"/></svg></button>
      </div>
      <div class="rail-label"><span>已打开</span></div>
      <div class="docs">
        <div class="doc-group">
          <button class="doc-row active" type="button" aria-expanded="true" title="数据结构 · 06 图的遍历.md">
            ${fileIcon("md")}<span class="doc-name">数据结构 · 06 图的遍历.md</span>
          </button>
${treeHTML("s01")}
        </div>
        <button class="doc-row" type="button" aria-expanded="false" title="期末复习提纲.pdf">
          ${fileIcon("pdf")}<span class="doc-name">期末复习提纲.pdf</span>
        </button>
        <button class="doc-row" type="button" aria-expanded="false" title="实验报告.docx">
          ${fileIcon("docx")}<span class="doc-name">实验报告.docx</span>
        </button>
      </div>
      <div class="rail-spacer"></div>
      <button class="open-btn" type="button" title="打开文件 (Ctrl+O)"><svg class="ic"><use href="#i-open"/></svg><span>打开文件</span></button>
    </aside>
    <main class="main">
      <div class="float-tools">
        <button class="float-btn" type="button" aria-label="查找" title="查找 (Ctrl+F)"><svg class="ic"><use href="#i-search"/></svg></button>
        <button class="float-btn aa" type="button" aria-label="阅读设置" title="阅读设置">Aa</button>
        <span class="float-sep" aria-hidden="true"></span>
        ${WIN_CONTROLS}
      </div>
      <div class="content" id="content">
        <article class="page">
${docHeader()}
${sectionsHTML(doc)}
        </article>
      </div>
    </main>
  </div>
</div>
<script>
(function(){
  const stage=document.getElementById("stage");
  const content=document.getElementById("content");
  const links=[...document.querySelectorAll(".tree a[data-target]")];
  const spyHeads=[...document.querySelectorAll(".sec-title, .subhead")];
  const setActive=(id)=>links.forEach(a=>a.classList.toggle("active", a.dataset.target===id));
  const go=(id)=>{
    const el=document.getElementById(id); if(!el)return;
    const y=el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 42;
    content.scrollTo({top:Math.max(0, y), behavior:"smooth"});
  };
  links.forEach(a=>a.addEventListener("click",e=>{e.preventDefault(); setActive(a.dataset.target); go(a.dataset.target);}));
  const railToggle=document.getElementById("railToggle");
  railToggle.addEventListener("click",()=>{
    const collapsed=stage.classList.toggle("rail-collapsed");
    railToggle.title=collapsed?"展开侧栏":"收起侧栏";
    railToggle.setAttribute("aria-label",railToggle.title);
  });
  let ticking=false;
  content.addEventListener("scroll",()=>{
    if(ticking)return; ticking=true;
    requestAnimationFrame(()=>{
      ticking=false;
      const limit=content.scrollTop+78;
      const contentBox=content.getBoundingClientRect();
      let cur=null;
      for(const h of spyHeads){
        const y=h.getBoundingClientRect().top - contentBox.top + content.scrollTop;
        if(y<=limit) cur=h;
      }
      setActive(cur ? cur.id : "s01");
    });
  });
})();
</script>
</body>
</html>`;
  fs.writeFileSync(path.join(root, "multi-doc.html"), html);
}

buildLightDesktop();
buildLongform();
buildMultiDoc();
console.log("Built light-desktop.html, longform.html, multi-doc.html from", LECTURE_PATH);
console.log("Title:", doc.title, "| sections:", doc.sections.length, "| outline items:", doc.outline.length);