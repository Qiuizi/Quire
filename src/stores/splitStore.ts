import { useSyncExternalStore } from "react";
import { toast } from "./notificationStore";
import { getWorkspace } from "./workspaceStore";
import { setLeftOpen, setRightOpen } from "./layoutStore";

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

export function setSplitLeftPercent(p: number): void {
  state = { ...state, leftPercent: Math.max(30, Math.min(70, p)) };
  emit();
}