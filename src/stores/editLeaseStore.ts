//! M3-B single-document edit lease store (one pane edits, the other becomes read-only on takeover).
import { createStore } from "../lib/store";
import { isTauri } from "../services/env";
import { ipcM3, onEditLeaseChanged } from "../services/ipcM3";
import type { EditLeaseChangedEvent } from "../services/contractM3";

export interface LeaseEntry {
  holderId: string;
  leaseId: string | null;
  granted: boolean;
  readOnlyBecauseTakenOver: boolean;
  currentHolderId: string | null;
}
export interface EditLeaseState {
  byPane: Record<string, LeaseEntry>;
}
const EMPTY: EditLeaseState = { byPane: {} };
const store = createStore<EditLeaseState>("quire.editLease.v1", () => EMPTY, () => EMPTY, { persist: false });

let seq = 0;
export function createHolderId(paneKey: string): string {
  seq += 1;
  return `${paneKey}-${Date.now().toString(36)}-${seq}`;
}
export function useEditLeases(): EditLeaseState { return store.use(); }
export function getLeases(): EditLeaseState { return store.get(); }
export function resetLeases(): void { store.set({ ...EMPTY, byPane: {} }); }

function patch(paneKey: string, entry: LeaseEntry | null): void {
  const next = { ...store.get().byPane };
  if (entry) next[paneKey] = entry; else delete next[paneKey];
  store.set({ byPane: next });
}

/** Pure reducer for quire://edit-lease-changed. Returns true when this pane must drop into read-only. */
export function applyLeaseChanged(entry: LeaseEntry | undefined, selfHolderId: string, ev: EditLeaseChangedEvent): { entry: LeaseEntry | undefined; forcedReadOnly: boolean } {
  if (!entry) return { entry, forcedReadOnly: false };
  if (ev.reason === "takenOver" && ev.holderId !== selfHolderId) {
    return { entry: { ...entry, granted: false, leaseId: null, readOnlyBecauseTakenOver: true, currentHolderId: ev.holderId }, forcedReadOnly: true };
  }
  if (ev.reason === "released" && ev.holderId === null && entry.granted) return { entry, forcedReadOnly: false };
  return { entry, forcedReadOnly: false };
}

let listening = false;
export async function ensureLeaseEvents(): Promise<void> {
  if (listening || !isTauri) return;
  listening = true;
  await onEditLeaseChanged((ev) => {
    const cur = store.get();
    const byPane = { ...cur.byPane };
    for (const [paneKey, entry] of Object.entries(byPane)) {
      const res = applyLeaseChanged(entry, entry.holderId, ev);
      if (res.entry) byPane[paneKey] = res.entry;
    }
    store.set({ byPane });
  });
}

export async function acquireEditLease(paneKey: string, docKey: string, takeover = false): Promise<LeaseEntry> {
  await ensureLeaseEvents();
  const existing = store.get().byPane[paneKey];
  const holderId = existing?.holderId ?? createHolderId(paneKey);
  if (!isTauri) {
    const entry: LeaseEntry = { holderId, leaseId: `local-${holderId}`, granted: true, readOnlyBecauseTakenOver: false, currentHolderId: holderId };
    patch(paneKey, entry);
    return entry;
  }
  const res = await ipcM3.editLeaseAcquire(docKey, holderId, takeover);
  const entry: LeaseEntry = {
    holderId, leaseId: res.leaseId, granted: res.granted,
    readOnlyBecauseTakenOver: !res.granted,
    currentHolderId: res.currentHolderId,
  };
  patch(paneKey, entry);
  return entry;
}

export async function releaseEditLease(paneKey: string, docKey: string): Promise<void> {
  const entry = store.get().byPane[paneKey];
  if (!entry) return;
  try {
    if (isTauri && entry.leaseId) await ipcM3.editLeaseRelease(docKey, entry.leaseId);
  } finally {
    patch(paneKey, null);
  }
}