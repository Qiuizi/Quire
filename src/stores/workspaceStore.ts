import { createStore } from "../lib/store";
import { samePath, splitPath } from "../lib/recent";
import { legacyKind } from "../lib/kind";
import type { AppErrorPayload, DocumentKind, OpenedDocument } from "../services/contract";
import { ipc } from "../services/ipc";
import { isEncryptedReason, toAppError } from "../services/errors";
import { generations } from "../services/generation";
import { bitmapCache } from "../services/bitmapCache";
import { pickFiles } from "../services/system";
import {
  adapterHooks,
  handleFromOpened,
  type AdapterRuntime,
  type DocumentHandle,
} from "../viewers/adapter";
import { createAdapter } from "../viewers/registry";
import { ensureTab, getTab, removeTab } from "./viewerStore";
import { showDialog, toast } from "./notificationStore";
import { recordRecentEntry, updateRecentPositionEntry } from "./recentStore";
import { setPage } from "./viewerStore";
import {
  bindWorkspaceProvider,
  cleanupEditTab,
  discardChanges,
  getEditState,
  requestCloseGuard,
} from "./editStore";

export interface TabRecord {
  id: string;
  path: string;
  name: string;
  kind: DocumentKind;
  legacyKind: string;
  sizeBytes: number;
  status: "opening" | "open" | "error";
  handle: DocumentHandle | null;
  adapter: AdapterRuntime | null;
  error: AppErrorPayload | null;
  createdAt: number;
}

interface WorkspaceState {
  tabs: TabRecord[];
  activeTabId: string | null;
  showLibrary: boolean;
}

const store = createStore<WorkspaceState>(
  "quire.workspace.v1",
  (raw) => (raw && typeof raw === "object" ? (raw as WorkspaceState) : { tabs: [], activeTabId: null, showLibrary: true }),
  () => ({ tabs: [], activeTabId: null, showLibrary: true }),
  { persist: false },
);

export const MAX_TABS = 12;
let seq = 0;
const tokens = new Map<string, number>();

function nextToken(tabId: string): number {
  const n = (tokens.get(tabId) ?? 0) + 1;
  tokens.set(tabId, n);
  return n;
}

function newTabId(): string {
  seq += 1;
  return `tab-${Date.now().toString(36)}-${seq}`;
}

function setState(patch: Partial<WorkspaceState>): void {
  store.set({ ...store.get(), ...patch });
}

function updateTab(tabId: string, patch: Partial<TabRecord>): void {
  const cur = store.get();
  const tabs = cur.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t));
  setState({ tabs });
}

export function useWorkspace(): WorkspaceState {
  return store.use();
}

export function getWorkspace(): WorkspaceState {
  return store.get();
}

export function getTabRecord(tabId: string | null): TabRecord | null {
  if (!tabId) return null;
  return store.get().tabs.find((t) => t.id === tabId) ?? null;
}

export function showLibrary(): void {
  setState({ showLibrary: true });
  bitmapCache.setActiveTab(null);
}

export function activateTab(tabId: string): void {
  if (!store.get().tabs.some((t) => t.id === tabId)) return;
  setState({ activeTabId: tabId, showLibrary: false });
  bitmapCache.setActiveTab(tabId);
}

export async function openPath(path: string, opts?: { tabId?: string }): Promise<void> {
  const cur = store.get();
  if (!opts?.tabId) {
    const existing = cur.tabs.find((t) => samePath(t.path, path));
    if (existing) {
      activateTab(existing.id);
      return;
    }
    if (cur.tabs.length >= MAX_TABS) {
      const victim = cur.tabs.find((t) => t.id !== cur.activeTabId);
      if (victim) await closeTab(victim.id);
    }
  }
  const tabId = opts?.tabId ?? newTabId();
  const target = getTabRecord(tabId);
  if (target) {
    await cleanupEditTab(tabId);
    await closeAdapterOf(target);
    updateTab(tabId, {
      path,
      name: splitPath(path).name,
      error: null,
      handle: null,
      adapter: null,
      status: "opening",
    });
  } else {
    const sp = splitPath(path);
    const rec: TabRecord = {
      id: tabId,
      path,
      name: sp.name,
      kind: "unknown",
      legacyKind: "unknown",
      sizeBytes: 0,
      status: "opening",
      handle: null,
      adapter: null,
      error: null,
      createdAt: Date.now(),
    };
    setState({ tabs: [...store.get().tabs, rec] });
  }
  setState({ activeTabId: tabId, showLibrary: false });
  bitmapCache.setActiveTab(tabId);
  await openInto(tabId, path);
}

async function openInto(tabId: string, path: string): Promise<void> {
  const myToken = nextToken(tabId);
  try {
    const opened = await ipc.openDocument(path, tabId);
    if (tokens.get(tabId) !== myToken || !getTabRecord(tabId)) {
      void ipc.releaseDocument(opened.docId, opened.rev, tabId).catch(() => undefined);
      return;
    }
    applyOpened(tabId, path, opened);
  } catch (e) {
    if (tokens.get(tabId) !== myToken || !getTabRecord(tabId)) return;
    const err = toAppError(e);
    updateTab(tabId, { status: "error", error: err, adapter: null, handle: null });
    if (err.code === "UNSUPPORTED_FORMAT" && isEncryptedReason(err)) {
      showDialog({
        title: "此 PDF 需要密码",
        description: "当前版本暂不支持打开需要密码的 PDF。",
        buttons: [
          { label: "知道了" },
          { label: "返回书库", primary: true, onClick: () => showLibrary() },
        ],
      });
    }
  }
}

function applyOpened(tabId: string, path: string, opened: OpenedDocument): void {
  const handle = handleFromOpened(tabId, path, opened);
  let adapter: AdapterRuntime;
  try {
    adapter = createAdapter(handle);
  } catch (e) {
    const err = toAppError(e);
    updateTab(tabId, { status: "error", error: err, handle, adapter: null });
    return;
  }
  const prev = getTab(tabId);
  ensureTab(tabId, {
    page: adapter.capabilities.pageNavigation ? 0 : prev.page,
    pageCount: adapter.capabilities.pageNavigation ? pageCountOf(handle) : null,
    zoom: 1,
    fit: "fit-width",
    rotation: 0,
    searchOpen: false,
    searchQuery: "",
    searchHits: [],
    searchIndex: 0,
    searchPartial: false,
  });
  generations.reset(tabId);
  updateTab(tabId, {
    path,
    name: displayNameOf(handle),
    kind: handle.kind,
    legacyKind: legacyKind(handle.kind),
    sizeBytes: handle.sizeBytes,
    handle,
    adapter,
    status: "open",
    error: null,
  });
  recordRecentEntry({
    path,
    name: displayNameOf(handle),
    kind: legacyKind(handle.kind),
    size: handle.sizeBytes,
  });
}

function pageCountOf(handle: DocumentHandle): number {
  return handle.meta && "pdf" in handle.meta ? handle.meta.pdf.pageCount : 0;
}

function displayNameOf(handle: DocumentHandle): string {
  if ("basic" in handle.meta && handle.meta.basic.name) return handle.meta.basic.name;
  return splitPath(handle.path).name;
}

async function closeAdapterOf(tab: TabRecord): Promise<void> {
  nextToken(tab.id);
  const adapter = tab.adapter;
  const handle = tab.handle;
  if (adapter) {
    try {
      await adapter.close();
    } catch {
      /* close must not block UI */
    }
  } else if (handle) {
    generations.flush(tab.id);
    await ipc.releaseDocument(handle.docId, handle.rev, tab.id).catch(() => undefined);
  }
  bitmapCache.releaseTab(tab.id);
  generations.reset(tab.id);
}

export async function closeTab(tabId: string): Promise<void> {
  const tab = getTabRecord(tabId);
  if (!tab) return;
  const edit = getEditState(tabId);
  if (edit.dirty) {
    const choice = await requestCloseGuard(tabId, tab.name);
    if (choice !== "discard") return;
    discardChanges(tabId);
  }
  await cleanupEditTab(tabId);
  await closeTabForce(tabId);
}

export async function closeTabForce(tabId: string): Promise<void> {
  const cur = store.get();
  const tab = cur.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const idx = cur.tabs.findIndex((t) => t.id === tabId);
  const rest = cur.tabs.filter((t) => t.id !== tabId);
  let active = cur.activeTabId;
  if (active === tabId) {
    active = rest.length ? rest[Math.min(idx, rest.length - 1)].id : null;
  }
  setState({
    tabs: rest,
    activeTabId: active,
    showLibrary: rest.length === 0 ? true : cur.showLibrary,
  });
  removeTab(tabId);
  bitmapCache.releaseTab(tabId);
  if (active) bitmapCache.setActiveTab(active);
  tokens.set(tabId, (tokens.get(tabId) ?? 0) + 1);
  await closeAdapterOf(tab);
}

export async function reopenTab(tabId: string): Promise<void> {
  const tab = getTabRecord(tabId);
  if (!tab) return;
  await openPath(tab.path, { tabId });
}

export async function retryTab(tabId: string): Promise<void> {
  await reopenTab(tabId);
}

export async function relocateTab(tabId: string): Promise<void> {
  const tab = getTabRecord(tabId);
  if (!tab) return;
  const paths = await pickFiles();
  if (paths.length === 0) return;
  await openPath(paths[0], { tabId });
}

export function closeAllBestEffort(): void {
  for (const tab of store.get().tabs) {
    if (tab.adapter) void tab.adapter.close().catch(() => undefined);
    else if (tab.handle) void ipc.releaseDocument(tab.handle.docId, tab.handle.rev, tab.id).catch(() => undefined);
  }
}

export function updateActivePosition(position: string): void {
  const tab = getTabRecord(store.get().activeTabId);
  if (tab) updateRecentPositionEntry(tab.path, position);
}

export function notifyPage(tabId: string, page: number): void {
  setPage(tabId, page);
}

/* SNAPSHOT_GONE in-place recovery: adapter re-opens same path/tabId, store refreshes handle. */
adapterHooks.onSnapshotRecovered = (tabId, opened) => {
  const tab = getTabRecord(tabId);
  if (!tab) return null;
  const handle = handleFromOpened(tabId, tab.path, opened);
  updateTab(tabId, {
    handle,
    kind: handle.kind,
    legacyKind: legacyKind(handle.kind),
    sizeBytes: handle.sizeBytes,
    status: "open",
    error: null,
  });
  return handle;
};

/** BUDGET_EXCEEDED render: one toast with retry action, page-level placeholder stays visible. */
adapterHooks.onRenderBudgetExceeded = (tabId) => {
  toast("渲染内存紧张，已暂停当前渲染", {
    actionLabel: "重试",
    durationMs: 8000,
    onAction: () => {
      getTabRecord(tabId)?.adapter?.retryRender?.();
    },
  });
};

/** Open a saved page after snapshot recovery. */
export function restoreTabPage(tabId: string): number {
  const st = getTab(tabId);
  if (st.page !== null) return st.page;
  return 0;
}
bindWorkspaceProvider(() => ({ getTabRecord }));

