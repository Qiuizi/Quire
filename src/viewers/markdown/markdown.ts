//! Offline-safe client-side Markdown renderer (replaces legacy markdown_html command).
//! Escapes raw HTML, blocks remote images & external links as inert annotated placeholders.

export interface MdOutlineItem {
  id: string;
  title: string;
  level: number;
  children: MdOutlineItem[];
}

export interface MarkdownRenderResult {
  html: string;
  outline: MdOutlineItem[];
  blockedImages: number;
  blockedLinks: number;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(text: string, seen: Map<string, number>): string {
  const base = `h-${text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-")}`;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

interface Ctx {
  blockedImages: number;
  blockedLinks: number;
}

function safeUrl(raw: string): string | null {
  const u = raw.trim();
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
  return null;
}

function inlineMd(src: string, ctx: Ctx): string {
  const parts: string[] = [];
  let rest = src;
  // Protect code spans first.
  const codeRe = /`([^`]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const plain = (text: string): string => {
    let t = escapeHtml(text);
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_all, alt: string, url: string) => {
      if (/^https?:\/\//i.test(url)) ctx.blockedImages += 1;
      return `<span class="md-blocked-image" data-remote-src="${escapeHtml(url)}">图片已阻止：${alt || "未命名"}</span>`;
    });
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_all, label: string, url: string) => {
      const safe = safeUrl(url);
      if (safe) {
        ctx.blockedLinks += 1;
        return `<a href="#" class="md-link-external" data-external-href="${escapeHtml(safe)}" rel="noreferrer">${label}</a>`;
      }
      if (url.startsWith("#")) {
        return `<a href="${escapeHtml(url)}" class="md-link-anchor">${label}</a>`;
      }
      if (/^quire:\/\/open\?/i.test(url)) {
        return `<a href="${escapeHtml(url)}" class="md-link-quire" data-local-href="${escapeHtml(url)}">${label}</a>`;
      }
      return `<span class="md-link-local" data-local-href="${escapeHtml(url)}">${label}</span>`;
    });
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    t = t.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
    return t;
  };
  while ((m = codeRe.exec(rest)) !== null) {
    parts.push(plain(rest.slice(last, m.index)));
    parts.push(`<code>${escapeHtml(m[1])}</code>`);
    last = m.index + m[0].length;
  }
  parts.push(plain(rest.slice(last)));
  return parts.join("");
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

export function renderMarkdown(md: string): MarkdownRenderResult {
  const ctx: Ctx = { blockedImages: 0, blockedLinks: 0 };
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const outline: MdOutlineItem[] = [];
  const stack: MdOutlineItem[] = [];
  const seen = new Map<string, number>();
  let i = 0;

  const addOutline = (item: MdOutlineItem): void => {
    while (stack.length && stack[stack.length - 1].level >= item.level) stack.pop();
    if (stack.length === 0) outline.push(item);
    else stack[stack.length - 1].children.push(item);
    stack.push(item);
  };

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || "";
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(
        `<pre class="md-code" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(code.join("\n"))}</code></pre>`,
      );
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].replace(/[*_`~]/g, "").trim();
      const id = slugify(title, seen);
      out.push(`<h${level} id="${id}">${inlineMd(heading[2], ctx)}</h${level}>`);
      addOutline({ id, title: title || `标题 ${outline.length + 1}`, level, children: [] });
      i += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr/>");
      i += 1;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${quote.map((q) => inlineMd(q, ctx)).join("<br/>")}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const th = header.map((c) => `<th>${inlineMd(c, ctx)}</th>`).join("");
      const trs = rows
        .map((r) => `<tr>${header.map((_h, ci) => `<td>${inlineMd(r[ci] ?? "", ctx)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`);
      continue;
    }

    const listMatch = line.match(/^\s{0,3}([-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      const ordered = /^\d/.test(listMatch[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const lm = lines[i].match(/^\s{0,3}([-*+]|\d+[.)])\s+(.*)$/);
        if (!lm || /^\d/.test(lm[1]) !== ordered) break;
        let body = lm[2];
        const task = body.match(/^\[( |x|X)\]\s+(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          body = `<input type="checkbox" disabled ${checked ? "checked" : ""}/> ${inlineMd(task[2], ctx)}`;
        } else {
          body = inlineMd(body, ctx);
        }
        items.push(`<li>${body}</li>`);
        i += 1;
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s{0,3}(#{1,6}\s|>|```)/.test(lines[i]) &&
      !/^\s{0,3}([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      para.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${para.map((p) => inlineMd(p, ctx)).join("<br/>")}</p>`);
  }

  return { html: out.join("\n"), outline, blockedImages: ctx.blockedImages, blockedLinks: ctx.blockedLinks };
}