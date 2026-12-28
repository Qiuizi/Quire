import type { Annotation } from "../adapter";

export interface HighlightSummary {
  total: number;
}

export interface HighlightOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

function wordBoundaryOk(text: string, start: number, end: number): boolean {
  return !isWordChar(text[start - 1]) && !isWordChar(text[end]);
}

function unwrapMarks(root: HTMLElement, selector: string): void {
  root.querySelectorAll(selector).forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  });
}

/** Wrap query matches in flow document text nodes with <mark class="flow-hit">, no HTML injection. */
export function applyFlowHighlights(
  root: HTMLElement,
  query: string,
  activeIndex: number,
  opts?: HighlightOptions,
): HighlightSummary {
  unwrapMarks(root, "mark.flow-hit");
  const q = query.trim();
  if (!q) return { total: 0 };
  const caseSensitive = !!opts?.caseSensitive;
  const wholeWord = !!opts?.wholeWord;
  const needle = caseSensitive ? q : q.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const el = node.parentElement;
      if (!el) return NodeFilter.FILTER_REJECT;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "MARK") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) textNodes.push(n as Text);

  let count = 0;
  const MAX_HITS = 500;
  for (const node of textNodes) {
    if (count >= MAX_HITS) break;
    const value = node.nodeValue ?? "";
    const hay = caseSensitive ? value : value.toLowerCase();
    let from = 0;
    const ranges: Array<[number, number]> = [];
    while (count + ranges.length < MAX_HITS) {
      const idx = hay.indexOf(needle, from);
      if (idx < 0) break;
      const end = idx + q.length;
      if (wholeWord && !wordBoundaryOk(value, idx, end)) {
        from = idx + Math.max(1, q.length);
        continue;
      }
      ranges.push([idx, end]);
      from = end;
    }
    if (ranges.length === 0) continue;
    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) frag.appendChild(document.createTextNode(value.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.className = "flow-hit";
      if (count === activeIndex) mark.classList.add("current");
      mark.textContent = value.slice(start, end);
      frag.appendChild(mark);
      count += 1;
      cursor = end;
    }
    if (cursor < value.length) frag.appendChild(document.createTextNode(value.slice(cursor)));
    node.parentNode?.replaceChild(frag, node);
  }
  const active = root.querySelector<HTMLElement>("mark.flow-hit.current");
  active?.scrollIntoView({ block: "center", inline: "nearest" });
  return { total: count };
}

/** Remove M2 annotation marks (used before re-applying after annotations change). */
export function clearFlowAnnotations(root: HTMLElement): void {
  unwrapMarks(root, "mark.flow-ann");
}

/** Paint M2 annotations as <mark class="flow-ann ann-{color}"> by locating the quote inside text nodes. */
export function applyFlowAnnotations(
  root: HTMLElement,
  items: Annotation[],
  pulseId: string | null,
): number {
  clearFlowAnnotations(root);
  let painted = 0;
  const sorted = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const a of sorted) {
    if (a.orphaned) continue;
    const quote = a.quote.trim();
    if (!quote) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const el = node.parentElement;
        if (!el) return NodeFilter.FILTER_REJECT;
        const tag = el.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "MARK") return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node: Node | null = null;
    let idx = -1;
    while ((node = walker.nextNode())) {
      const value = (node as Text).nodeValue ?? "";
      const at = value.indexOf(quote);
      if (at >= 0) {
        idx = at;
        break;
      }
    }
    if (!node || idx < 0) continue;
    const textNode = node as Text;
    const value = textNode.nodeValue ?? "";
    const mark = document.createElement("mark");
    mark.className = `flow-ann ann-${a.color} ann-${a.kind}${pulseId === a.id ? " is-pulse" : ""}`;
    mark.dataset.annId = a.id;
    mark.title = a.note || a.quote;
    const after = textNode.splitText(idx);
    after.splitText(quote.length);
    mark.textContent = after.nodeValue;
    after.parentNode?.replaceChild(mark, after);
    painted += 1;
  }
  return painted;
}