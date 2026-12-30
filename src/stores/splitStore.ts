import { useSyncExternalStore } from "react";
import { toast } from "./notificationStore";
import { getWorkspace } from "./workspaceStore";
import { setLeftOpen, setRightOpen } from "./layoutStore";
import { getSplitWorkspace } from "./splitWorkspaceStore";

interface SplitState {
  splitTabId: string | null;
  syncScroll: boolean;
  leftPercent: number;
}

let state: SplitState = { splitTabId: null, syncScroll: true, leftPercent: 50 };
const listeners = new Set<() => void>();

function emit(): void {
  state = { ...state };
  listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

export function useSplit(): SplitState {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    () => state,
    () => state,
  );
}

export function getSplit(): SplitState {
  return state;
}

export function openSplit(tabId: string): void {
  const ws = getWorkspace();
  const active = ws.activeTabId;
  if (ws.showLibrary || !active) return;
  if (!ws.tabs.some((t) => t.id === tabId)) return;
  if (tabId === active) return;
  if (window.innerWidth < 1280) {
    setLeftOpen(false);
    setRightOpen(false);
  }
  state = { ...state, splitTabId: tabId };
  emit();
}

export function openSplitWithAnother(): void {
  const ws = getWorkspace();
  const active = ws.activeTabId;
  if (ws.showLibrary || !active) {
    toast("请先打开文档再分屏对照");
    return;
  }
  const other = ws.tabs.find((t) => t.id !== active);
  if (!other) {
    toast("至少打开两个标签页才能分屏对照");
    return;
  }
  openSplit(other.id);
}

export function closeSplit(): void {
  state = { ...state, splitTabId: null };
  emit();
}

export function toggleSyncScroll(): void {
  state = { ...state, syncScroll: !state.syncScroll };
  emit();
}

/** C: 焦点标签：未分屏/焦点左栏 → activeTabId；分屏且焦点右栏 → splitTabId（须仍存在）。 */
export function resolveFocusedTabId(activeTabId: string | null, splitTabId: string | null, splitOpen: boolean, focusedPane: "primary" | "secondary", tabIds: string[]): string | null {
  if (splitOpen && focusedPane === "secondary" && splitTabId && tabIds.includes(splitTabId)) return splitTabId;
  return activeTabId;
}

export function getFocusedTabId(): string | null {
  const ws = getWorkspace();
  const split = getSplit();
  const sw = getSplitWorkspace();
  const open = Boolean(split.splitTabId && ws.tabs.some((t) => t.id === split.splitTabId));
  return resolveFocusedTabId(ws.activeTabId, split.splitTabId, open, sw.focusedPane, ws.tabs.map((t) => t.id));
}

export function paneNameForTab(tabId: string): string {
  const ws = getWorkspace();
  const split = getSplit();
  if (!split.splitTabId) return "";
  if (tabId === split.splitTabId && tabId !== ws.activeTabId) return "右栏";
  if (tabId === ws.activeTabId) return "左栏";
  return "";
}

export function setSplitLeftPercent(p: number): void {
  state = { ...state, leftPercent: Math.max(30, Math.min(70, p)) };
  emit();
}
