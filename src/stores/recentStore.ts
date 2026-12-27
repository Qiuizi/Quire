import { createStore } from "../lib/store";
import {
  normalizeRecent,
  recordRecent,
  removeRecent,
  updateRecentPosition,
  type RecentEntry,
} from "../lib/recent";

export const recentStore = createStore<RecentEntry[]>("quire.recent.v1", normalizeRecent, () => []);

export function useRecentEntries(): RecentEntry[] {
  return recentStore.use();
}

export function recordRecentEntry(info: { path: string; name: string; kind: string; size: number }): void {
  const prev = recentStore.get();
  const next = recordRecent(prev, info, Date.now());
  recentStore.set(next);
}

export function removeRecentEntry(path: string): void {
  const prev = recentStore.get();
  recentStore.set(removeRecent(prev, path));
}

export function updateRecentPositionEntry(path: string, position: string): void {
  const prev = recentStore.get();
  const next = updateRecentPosition(prev, path, position);
  if (next !== prev) recentStore.set(next);
}