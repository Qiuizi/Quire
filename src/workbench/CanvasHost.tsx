import { useEffect, useReducer, type CSSProperties } from "react";
import { useWorkspace } from "../stores/workspaceStore";
import { showLibrary, reopenTab, relocateTab, retryTab } from "../stores/workspaceStore";
import { useAppearance, useTheme } from "../stores/appearanceStore";
import { canonicalPath } from "../lib/recent";
import { toast } from "../stores/notificationStore";
import { ipcV040 } from "../services/ipcV040";
import { getTabRecord } from "../stores/workspaceStore";
import { AdapterContext } from "../viewers/AdapterContext";
import CanvasErrorView from "./CanvasErrorView";

/** Slot 4: mounts the active adapter's View for one tab; owns open lifecycle & error presentation. */
export default function CanvasHost({ tabId, visible }: { tabId: string; visible: boolean }) {
  const ws = useWorkspace();
  const appearance = useAppearance();
  const { resolved: theme } = useTheme();
  const [, force] = useReducer((x: number) => x + 1, 0);
  const tab = ws.tabs.find((t) => t.id === tabId);
  const adapter = tab?.adapter ?? null;

  useEffect(() => {
    if (!adapter) return;
    const off = adapter.subscribe(force);
    if (adapter.getStatus().state === "idle") void adapter.open();
    return () => {
      off();
    };
  }, [adapter]);

  const status = adapter?.getStatus() ?? { state: "idle" as const };
  const error = tab?.error ?? (status.state === "error" ? status.error : null);
  const errCode = error?.code;

  useEffect(() => {
    if (errCode === "INVALID_ARGUMENT") toast("请求参数有误，请重试");
  }, [errCode, tabId]);

  const inverted =
    theme === "dark" &&
    adapter != null &&
    (appearance.invertByPath[canonicalPath(adapter.handle.path)] ?? false);

  const readingStyle = {
    "--reading-font":
      appearance.fontFamily === "serif"
        ? "var(--font-reading-serif)"
        : appearance.fontFamily === "sans"
          ? "var(--font-reading-sans)"
          : "var(--font-mono)",
    "--reading-size": `${appearance.fontSize}px`,
    "--reading-line-height": String(appearance.lineHeight),
    "--reading-measure": `${appearance.measure}ch`,
  } as CSSProperties;

  const actions = {
    retry: () => {
      if (error?.code === "RENDER_TIMEOUT" && adapter?.retryRender) {
        adapter.retryRender();
      } else if (error?.code === "SNAPSHOT_GONE" && adapter?.recoverSnapshot) {
        void adapter.recoverSnapshot();
      } else if (tab?.status === "error") {
        void retryTab(tabId);
      } else {
        void reopenTab(tabId);
      }
    },
    home: () => showLibrary(),
    relocate: () => void relocateTab(tabId),
    openTabs: () => window.dispatchEvent(new CustomEvent("quire:open-tab-search")),
    reveal: () => {
      const rec = getTabRecord(tabId);
      const p = rec?.path;
      if (!p) return;
      void ipcV040.revealInFolder(p).catch((e) => {
        const err = e as { code?: string; details?: { reason?: string } };
        toast(err.code === "NOT_FOUND" ? "文件已不存在" : err.details?.reason === "pathNotAllowed" ? "只能定位书库中的文档或本次保存、导出的文件" : err.code === "IO_ERROR" ? "无法打开文件夹" : "无法打开文件夹");
      });
    },
  };

  return (
    <div
      className="canvas-host"
      data-paper={appearance.paper}
      data-doc-invert={inverted ? "true" : undefined}
      data-tab-id={tabId}
      style={readingStyle}
      hidden={!visible}
    >
      {tab && error ? (
        <CanvasErrorView error={error} actions={actions} />
      ) : adapter &&
        tab &&
        tab.status === "open" &&
        (status.state === "ready" ||
          status.state === "degraded" ||
          (status.state === "opening" && ["docx", "pptx", "xlsx"].includes(adapter.kind))) ? (
        <AdapterContext.Provider value={adapter}>
          <adapter.View tabId={tabId} />
        </AdapterContext.Provider>
      ) : (
        <div className="canvas-loading" role="status">
          <span className="spinner" />
          <span>{tab ? `正在打开 ${tab.name}` : "正在打开文档"}</span>
        </div>
      )}
    </div>
  );
}

