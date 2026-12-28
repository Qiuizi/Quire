import type { CompanionQuoteInput } from "./companionQuote";

/** Pending companion quotes keyed by the companion note tab id until FlowEditor consumes them. */
const inbox = new Map<string, CompanionQuoteInput[]>();

export function enqueueCompanionQuote(tabId: string, quote: CompanionQuoteInput): void {
  const list = inbox.get(tabId) ?? [];
  list.push(quote);
  inbox.set(tabId, list);
}

export function hasPendingCompanionQuote(tabId: string): boolean {
  return (inbox.get(tabId)?.length ?? 0) > 0;
}

export function consumeCompanionQuote(tabId: string): CompanionQuoteInput | undefined {
  const list = inbox.get(tabId);
  if (!list || list.length === 0) return undefined;
  const next = list.shift();
  if (list.length === 0) inbox.delete(tabId);
  return next;
}

export function clearCompanionQuotes(): void {
  inbox.clear();
}