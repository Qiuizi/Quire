//! M3-B companion-note quote blocks and quire://open backlink parsing.
export interface CompanionQuoteInput {
  quote: string;
  docKey: string;
  docPath?: string | null;
  docTitle?: string;
  page?: number | null;
  chapter?: string | null;
  spineIndex?: number | null;
}

/** Build a Markdown quote block carrying a quire://open backlink. */
export function buildCompanionQuote(input: CompanionQuoteInput): string {
  const params = new URLSearchParams();
  params.set("doc", input.docKey);
  if (input.docPath) params.set("path", input.docPath);
  if (typeof input.page === "number" && input.page >= 0) params.set("page", String(input.page + 1));
  if (typeof input.spineIndex === "number" && input.spineIndex >= 0) params.set("spine", String(input.spineIndex));
  const location = input.chapter ?? (typeof input.page === "number" ? `第 ${input.page + 1} 页` : null);
  const header = location ? `> — ${input.docTitle ?? input.docKey} · ${location}` : `> — ${input.docTitle ?? input.docKey}`;
  const lines = input.quote.trim().split(/\r?\n/).map((l) => `> ${l}`).join("\n");
  return `${lines}\n${header} [回链](quire://open?${params.toString()})\n`;
}

/** Insert a quote block at the textarea cursor (or end) and return new content + cursor. */
export function insertQuoteAtCursor(content: string, cursor: number, block: string): { content: string; cursor: number } {
  const pos = Math.max(0, Math.min(content.length, cursor));
  const before = content.slice(0, pos);
  const after = content.slice(pos);
  const lead = before.length && !before.endsWith("\n") ? "\n\n" : before.length ? "\n" : "";
  const tail = after.length && !after.startsWith("\n") ? "\n\n" : after.length ? "\n" : "";
  const inserted = `${lead}${block}${tail}`;
  return { content: `${before}${inserted}${after}`, cursor: pos + inserted.length };
}

export interface QuireOpenLink {
  doc: string;
  path: string | null;
  page: number | null;
  spineIndex: number | null;
}
export function parseQuireOpenLink(href: string): QuireOpenLink | null {
  if (!href || !href.startsWith("quire://open")) return null;
  const qIndex = href.indexOf("?");
  if (qIndex < 0) return null;
  const params = new URLSearchParams(href.slice(qIndex + 1));
  const doc = params.get("doc");
  if (!doc) return null;
  const pageRaw = params.get("page");
  const spineRaw = params.get("spine");
  const p = pageRaw == null ? Number.NaN : Number(pageRaw);
  const s = spineRaw == null ? Number.NaN : Number(spineRaw);
  return {
    doc,
    path: params.get("path"),
    page: Number.isFinite(p) && p > 0 ? p - 1 : null,
    spineIndex: Number.isFinite(s) && s >= 0 ? s : null,
  };
}

/** Handle clicks inside rendered Markdown: intercept quire://open and dispatch a jump event. */
export function installCompanionLinkHandler(root: HTMLElement, onJump: (link: QuireOpenLink, quoteEl: HTMLElement | null) => void): () => void {
  const handler = (e: MouseEvent) => {
    const a = (e.target as HTMLElement | null)?.closest?.("a") as HTMLAnchorElement | null;
    if (!a) return;
    const href = a.getAttribute("href") ?? "";
    const link = parseQuireOpenLink(href);
    if (!link) return;
    e.preventDefault();
    onJump(link, a.closest("blockquote") as HTMLElement | null);
  };
  root.addEventListener("click", handler);
  return () => root.removeEventListener("click", handler);
}