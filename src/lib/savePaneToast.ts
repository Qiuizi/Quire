import { getSplit } from "../stores/splitStore";
import { getWorkspace } from "../stores/workspaceStore";

export function paneNameFrom(tabId: string, activeTabId: string | null, splitTabId: string | null): string {
  if (!splitTabId) return "";
  if (tabId === splitTabId && tabId !== activeTabId) return "右栏";
  if (tabId === activeTabId) return "左栏";
  return "";
}

export function savedToastFor(tabId: string, activeTabId: string | null, splitTabId: string | null, fileName?: string): string {
  const pane = paneNameFrom(tabId, activeTabId, splitTabId);
  const tail = fileName ? `：${fileName}` : "";
  return pane ? `已保存${pane}${tail}` : `已保存${tail}`;
}

export function savedToast(tabId: string, fileName?: string): string {
  const ws = getWorkspace();
  const sp = getSplit();
  return savedToastFor(tabId, ws.activeTabId, sp.splitTabId, fileName);
}
