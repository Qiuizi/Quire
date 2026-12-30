import { useSyncExternalStore } from "react";
import type { SelectionInfo } from "../viewers/adapter";

/** D: 选区回显按 tab 原子提交 + 焦点回显守卫。 */
export interface SelectionToken {
  tabId: string;
  epoch: number;
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
}

let focusEpoch = 0;
let seq = 0;
const listeners = new Set<() => void>();
let echoes: ReadonlyMap<string, { selection: SelectionInfo; seq: number }> = new Map();

export function currentFocusEpoch(): number { return focusEpoch; }
export function bumpSelectionFocusEpoch(): void { focusEpoch += 1; listeners.forEach((fn) => fn()); }

export function beginSelectionEcho(tabId: string, sel: Selection): SelectionToken {
  return {
    tabId, epoch: focusEpoch,
    anchorNode: sel.anchorNode, anchorOffset: sel.anchorOffset,
    focusNode: sel.focusNode, focusOffset: sel.focusOffset,
  };
}

export function selectionMatchesToken(token: SelectionToken, sel: Selection): boolean {
  return token.anchorNode === sel.anchorNode && token.anchorOffset === sel.anchorOffset
    && token.focusNode === sel.focusNode && token.focusOffset === sel.focusOffset;
}

export function isEchoTokenCurrent(token: SelectionToken): boolean {
  return token.epoch === focusEpoch;
}

export function commitSelectionEcho(tabId: string, token: SelectionToken, sel: Selection | null, hostTabId: string | null, info: SelectionInfo | null): boolean {
  if (!sel || !info || info.rects.length === 0) return false;
  if (token.tabId !== tabId || hostTabId !== tabId) return false;
  if (!isEchoTokenCurrent(token)) return false;
  if (!selectionMatchesToken(token, sel)) return false;
  const next = new Map(echoes);
  next.set(tabId, { selection: info, seq: ++seq });
  echoes = next;
  listeners.forEach((fn) => fn());
  return true;
}

export function clearSelectionEcho(tabId: string): void {
  if (!echoes.has(tabId)) return;
  const next = new Map(echoes);
  next.delete(tabId);
  echoes = next;
  listeners.forEach((fn) => fn());
}

export function clearAllSelectionEchoes(): void {
  if (echoes.size === 0) return;
  echoes = new Map();
  listeners.forEach((fn) => fn());
}

export function getSelectionEcho(tabId: string): SelectionInfo | null {
  return echoes.get(tabId)?.selection ?? null;
}

export function useSelectionFocusEpoch(): number {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    () => focusEpoch,
    () => focusEpoch,
  );
}

export function selectionHostTab(sel: Selection | null): string | null {
  const node = sel?.anchorNode ?? null;
  const el = node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
  if (!el || el.closest(".wb-sel-toolbar, .wb-note-card, .wb-command-palette, .wb-findbar")) return null;
  const host = el.closest<HTMLElement>(".canvas-host");
  return host?.dataset.tabId ?? null;
}
