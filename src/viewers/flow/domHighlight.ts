export interface HighlightSummary {
  total: number;
}

/** Wrap query matches in flow document text nodes with <mark class="flow-hit">, no HTML injection. */
export function applyFlowHighlights(root: HTMLElement, query: string, activeIndex: number): HighlightSummary {
  // Remove old marks first.
  root.querySelectorAll("mark.flow-hit").forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  });
  const q = query.trim();
  if (!q) return { total: 0 };
  const lower = q.toLowerCase();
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
    const hay = value.toLowerCase();
    let from = 0;
    const ranges: Array<[number, number]> = [];
    while (count + ranges.length < MAX_HITS) {
      const idx = hay.indexOf(lower, from);
      if (idx < 0) break;
      ranges.push([idx, idx + q.length]);
      from = idx + q.length;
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