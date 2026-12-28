import { samePath } from "../../lib/recent";
import { isTauri } from "../../services/env";
import { resolveDocKey } from "../../stores/annotationStore";
import { toast } from "../../stores/notificationStore";
import { focusPane } from "../../stores/splitWorkspaceStore";
import { activateTab, getWorkspace, openPath } from "../../stores/workspaceStore";
import { getTab } from "../../stores/viewerStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import type { QuireOpenLink } from "./companionQuote";

function pulseTarget(tabId: string, link: QuireOpenLink): void {
  const host = document.querySelector<HTMLElement>(`.canvas-host[data-tab-id="${CSS.escape(tabId)}"]`);
  if (!host) return;
  let target: HTMLElement | null = null;
  if (link.spineIndex != null) {
    target = host.querySelector<HTMLElement>(".epub-viewer");
  } else if (link.page != null) {
    target = host.querySelector<HTMLElement>(`.pdf-page[data-page="${link.page}"]`)
      ?? host.querySelector<HTMLElement>(".pdf-scroll");
  }
  target = target ?? host;
  target.classList.remove("m3-backlink-pulse");
  // Force restart if the user clicks the same backlink twice.
  void target.offsetWidth;
  target.classList.add("m3-backlink-pulse");
  window.setTimeout(() => target?.classList.remove("m3-backlink-pulse"), 1200);
  if (target !== host) target.scrollIntoView({ block: "center", behavior: "smooth" });
}

async function waitReady(tabId: string): Promise<AdapterRuntime | null> {
  for (let i = 0; i < 25; i += 1) {
    const rec = getWorkspace().tabs.find((t) => t.id === tabId);
    if (rec?.adapter && rec.status === "open") return rec.adapter;
    await new Promise((r) => window.setTimeout(r, 60));
  }
  return getWorkspace().tabs.find((t) => t.id === tabId)?.adapter ?? null;
}

async function findSourceTab(link: QuireOpenLink): Promise<string | null> {
  const ws = getWorkspace();
  if (link.path) {
    const byPath = ws.tabs.find((t) => samePath(t.path, link.path!));
    if (byPath) return byPath.id;
  }
  if (!isTauri && link.path) return null;
  for (const tab of ws.tabs) {
    const adapter = tab.adapter;
    if (!adapter || tab.status !== "open") continue;
    try {
      const key = await resolveDocKey(adapter.handle.docId, adapter.handle.rev);
      if (key === link.doc) return tab.id;
    } catch { /* skip */ }
  }
  return null;
}

/** Clicking a quire://open backlink in the companion note: jump the left document + 1.2s pulse. */
export async function jumpToCompanionBacklink(link: QuireOpenLink): Promise<void> {
  let tabId = await findSourceTab(link);
  if (!tabId && link.path) {
    await openPath(link.path);
    const rec = getWorkspace().tabs.find((t) => samePath(t.path, link.path!));
    tabId = rec?.id ?? getWorkspace().activeTabId;
  }
  if (!tabId) {
    toast("未找到回链对应的源文档，可能已关闭或移动");
    return;
  }
  activateTab(tabId);
  focusPane("primary");
  const adapter = await waitReady(tabId);
  if (!adapter) return;
  if (link.spineIndex != null && adapter.kind === "epub") {
    adapter.goToPage(link.spineIndex);
  } else if (link.page != null) {
    if (adapter.kind === "pdf" || adapter.kind === "epub") {
      adapter.goToPage(link.page);
    } else if ("jumpToAnchor" in adapter && typeof (adapter as { jumpToAnchor?: (a: unknown) => void }).jumpToAnchor === "function") {
      (adapter as { jumpToAnchor: (a: unknown) => void }).jumpToAnchor({ page: link.page });
    } else {
      adapter.focusLocator?.({ kind: "pdf", page: link.page + 1 });
    }
    // Keep the tab's page indicator in sync for viewers that use it.
    const cur = getTab(tabId);
    if ((cur.page ?? 0) !== link.page && adapter.kind === "pdf") {
      adapter.goToPage(link.page);
    }
  }
  window.setTimeout(() => pulseTarget(tabId!, link), 90);
}