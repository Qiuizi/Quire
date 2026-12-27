// Reads the real lecture Markdown and converts it to semantic HTML blocks.
// No body text is ever rasterized: every paragraph, table cell and code line
// in the mockups comes from this parse of the source file.
import fs from "node:fs";

export const LECTURE_PATH =
  "C:\\Users\\123\\.codex\\visualizations\\2026\\12\\26\\01a2b1a6-1d4a-7981-b1fa-43b60407188e\\数据结构 · 06 图的遍历.md";

const esc = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function inline(text) {
  return esc(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function highlightPython(src) {
  const kw = /\b(def|for|in|if|not|return|print|sorted|seen|graph|visit)\b/g;
  return esc(src)
    .split("\n")
    .map((line) => {
      if (line.trim().startsWith("#")) return `<span class="tok-com">${line}</span>`;
      return line
        .replace(/(&quot;|")([^"]*)(&quot;|")/g, '<span class="tok-str">$1$2$3</span>')
        .replace(kw, (m) => {
          if (m === "seen" || m === "graph" || m === "visit") return m;
          return `<span class="tok-kw">${m}</span>`;
        })
        .replace(/\b(\d+)\b/g, '<span class="tok-num">$1</span>');
    })
    .join("\n");
}

export function parseLecture(sourcePath = LECTURE_PATH) {
  const raw = fs.readFileSync(sourcePath, "utf8").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const doc = { title: "", front: [], sections: [], outline: [] };
  let cur = null;
  let curH3 = 0;
  let i = 0;

  const pushBlock = (block) => {
    if (cur) cur.blocks.push(block);
    else doc.front.push(block);
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("# ")) {
      doc.title = line.slice(2).trim();
      i++;
      continue;
    }
    if (line.startsWith("## ")) {
      const m = line.slice(3).trim().match(/^(\d+)[\s\u3000]+(.+)$/);
      const num = m ? m[1] : "";
      const title = m ? m[2] : line.slice(3).trim();
      cur = { id: `s${num || doc.sections.length + 1}`, num, title, blocks: [], children: [] };
      curH3 = 0;
      doc.sections.push(cur);
      doc.outline.push({
        type: "h2",
        id: cur.id,
        num: cur.num,
        title: cur.title,
        children: cur.children,
      });
      i++;
      continue;
    }
    if (line.startsWith("### ")) {
      const title = line.slice(4).trim();
      curH3++;
      const id = `${cur.id}-sub-${curH3}`;
      const h3 = { type: "h3", id, title };
      pushBlock(h3);
      cur.children.push({ type: "h3", id, title });
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      i++; // closing fence
      if (lang === "text") pushBlock({ type: "diagram", alt: buf.join("\n") });
      else pushBlock({ type: "code", lang, code: buf.join("\n") });
      continue;
    }
    if (line.trim().startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const r = splitRow(lines[i]);
        if (!r.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(r);
        i++;
      }
      pushBlock({ type: "table", header: rows[0], rows: rows.slice(1) });
      continue;
    }
    if (line.trim().startsWith(">")) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        buf.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      pushBlock({ type: "quote", text: buf.join(" ") });
      continue;
    }
    if (/^\d+\.\s/.test(line.trim())) {
      const items = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      pushBlock({ type: "ol", items });
      continue;
    }
    // paragraph: one logical line per paragraph in this file; consume continuation lines defensively
    const buf = [line.trim()];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#|\||>|```|\d+\.\s)/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("|")
    ) {
      buf.push(lines[i].trim());
      i++;
    }
    pushBlock({ type: "p", text: buf.join("") });
  }

  doc.metaParts = (doc.front[0]?.text || "")
    .split(/[\/／]/)
    .map((s) => s.replace(/[\s\u3000]+/g, " ").trim())
    .filter(Boolean);
  doc.lead = doc.front[1]?.text || "";
  return doc;
}

export function metaHTML(doc, cls = "doc-meta") {
  return `<div class="${cls}">${doc.metaParts
    .map((p) => `<span>${esc(p)}</span>`)
    .join('<i class="meta-sep" aria-hidden="true">/</i>')}</div>`;
}

// 校道示意图：viewBox 与显示宽度一致（560px），节点字母与地点名都按 13px 渲染。
export function diagramSVG(cls = "graph") {
  const nodes = [
    ["A", 80, 66],
    ["B", 212, 32],
    ["C", 212, 100],
    ["D", 344, 66],
    ["E", 476, 66],
  ];
  return `<svg class="${cls}" viewBox="0 0 560 126" role="img" aria-label="校道示意图：北门 A 连接图书馆 B 与操场 C，B 和 C 都连接食堂 D，D 连接湖边 E">
  <g class="g-edges">
    <path d="M80 66 L212 32"/><path d="M80 66 L212 100"/><path d="M212 32 L344 66"/><path d="M212 100 L344 66"/><path d="M344 66 L476 66"/>
  </g>
  <g class="g-nodes">
    ${nodes.map(([n, x, y]) => `<g class="g-node"><circle cx="${x}" cy="${y}" r="15"/><text x="${x}" y="${y + 4.6}">${n}</text></g>`).join("")}
  </g>
  <g class="g-labels">
    <text x="80" y="100" text-anchor="middle">北门</text>
    <text x="236" y="28">图书馆</text>
    <text x="236" y="112">操场</text>
    <text x="344" y="100" text-anchor="middle">食堂</text>
    <text x="476" y="100" text-anchor="middle">湖边</text>
  </g>
</svg>`;
}

export function renderBlocks(blocks, { idPrefix = "" } = {}) {
  return blocks
    .map((b) => {
      if (b.type === "h3") return `<h3 id="${idPrefix}${b.id}" class="subhead">${inline(b.title)}</h3>`;
      if (b.type === "p") return `<p>${inline(b.text)}</p>`;
      if (b.type === "diagram")
        return `<figure class="figure" aria-label="图：校道示意图与五个地点">${diagramSVG()}</figure>`;
      if (b.type === "table") {
        return `<div class="table-block">
  <table class="data-table">
    <thead><tr>${b.header.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>
    <tbody>${b.rows
      .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody>
  </table>
</div>`;
      }
      if (b.type === "code") {
        return `<pre class="code-block" aria-label="深度优先搜索 Python 代码"><code>${highlightPython(b.code)}</code></pre>`;
      }
      if (b.type === "quote") return `<blockquote>${inline(b.text)}</blockquote>`;
      if (b.type === "ol") return `<ol>${b.items.map((it) => `<li>${inline(it)}</li>`).join("")}</ol>`;
      return "";
    })
    .join("\n");
}

export function sectionHTML(sec, { idPrefix = "" } = {}) {
  return `<section class="sec" id="${idPrefix}${sec.id}">
  <h2 class="sec-title"><span class="sec-num">${esc(sec.num)}</span><span class="sec-name">${esc(sec.title)}</span></h2>
  ${renderBlocks(sec.blocks, { idPrefix })}
</section>`;
}

export function sectionsHTML(doc, { idPrefix = "", only = null } = {}) {
  const list = only ? doc.sections.filter((s) => only.includes(s.id)) : doc.sections;
  return list.map((sec) => sectionHTML(sec, { idPrefix })).join("\n");
}

export const ICONS = `<svg class="sprite" aria-hidden="true" focusable="false"><defs>
<symbol id="i-brand" viewBox="0 0 24 24"><path d="M12 5.4C10 3.9 7.1 3.3 4 4.1v13.4c3.1-.8 6-.2 8 1.3 2-1.5 4.9-2.1 8-1.3V4.1c-3.1-.8-6-.2-8-1.3Z"/><path d="M12 5.4v13.4"/></symbol>
<symbol id="i-back" viewBox="0 0 24 24"><path d="M14.5 6 8.5 12l6 6"/></symbol>
<symbol id="i-list" viewBox="0 0 24 24"><path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.6 6.5h.1M4.6 12h.1M4.6 17.5h.1"/></symbol>
<symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.4"/><path d="M15.6 15.6 20 20"/></symbol>
<symbol id="i-bookmark" viewBox="0 0 24 24"><path d="M6.5 4.5h11a1 1 0 0 1 1 1V20l-6.5-4-6.5 4V5.5a1 1 0 0 1 1-1Z"/></symbol>
<symbol id="i-sliders" viewBox="0 0 24 24"><path d="M4 7h7M15 7h5M4 12h3M11 12h9M4 17h9M17 17h3"/><circle cx="13" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="17" r="2"/></symbol>
<symbol id="i-pencil" viewBox="0 0 24 24"><path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5v3Z"/><path d="M14.5 6.5l3 3"/></symbol>
<symbol id="i-pin" viewBox="0 0 24 24"><path d="M12 16.5V21"/><path d="M8.5 3.5h7l-1 6 2.5 2.5v2h-10v-2L9.5 9.5l-1-6Z"/></symbol>
<symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 11.2v5.3M12 7.9v.2"/></symbol>
<symbol id="i-menu" viewBox="0 0 24 24"><path d="M4.5 7h15M4.5 12h15M4.5 17h15"/></symbol>
<symbol id="i-chevron" viewBox="0 0 24 24"><path d="M6.5 9.5 12 15l5.5-5.5"/></symbol>
<symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5.5v13M5.5 12h13"/></symbol>
<symbol id="i-minus" viewBox="0 0 24 24"><path d="M5.5 12h13"/></symbol>
<symbol id="i-close" viewBox="0 0 24 24"><path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/></symbol>
<symbol id="i-max" viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="1.7"/></symbol>
<symbol id="i-file" viewBox="0 0 24 24"><path d="M6.8 3.6h6.8L18 8v12.4H6.8Z"/><path d="M13.4 3.6V8H18"/></symbol>
<symbol id="i-docs" viewBox="0 0 24 24"><rect x="7.6" y="3.8" width="12.2" height="14.4" rx="2"/><path d="M16.2 18.6v.6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8.6a2 2 0 0 1 2-2h1.4"/></symbol>
<symbol id="i-open" viewBox="0 0 24 24"><path d="M3.8 8V6.6a2 2 0 0 1 2-2h4.1l1.8 2h6.5a2 2 0 0 1 2 2V9"/><path d="M4 9.5h16.2l-1.7 8.8a1.6 1.6 0 0 1-1.6 1.3H6.1a1.6 1.6 0 0 1-1.6-1.3L3 9.5Z"/></symbol>
<symbol id="i-panel-close" viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><path d="M9.5 4.5v15"/><path d="M13.5 12h4M15.5 9.8 13.2 12l2.3 2.2"/></symbol>
<symbol id="i-panel-open" viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><path d="M9.5 4.5v15"/><path d="M17.5 12h-4M15.7 9.8 13.5 12l2.2 2.2"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24"><path d="M5 12.5 9.5 17 19 7.5"/></symbol>
</defs></svg>`;

export function spriteCSS() {
  return `.sprite{position:absolute;width:0;height:0;overflow:hidden}
svg.ic{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;display:block}
.ibtn.sm svg.ic{width:17px;height:17px}
.win-btn svg.ic{width:14px;height:14px;stroke-width:1.3}`;
}
