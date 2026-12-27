import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import LibraryNav from "../library/LibraryNav";
import type { AdapterRuntime, DrawerSegment, OutlineNode } from "../viewers/adapter";
import { layoutStore, useLayout, setDrawerSegment, setLeftWidth } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useTabView } from "../stores/viewerStore";
import OutlinePanel from "./OutlinePanel";
import ThumbnailPanel from "./ThumbnailPanel";
import AnnotationPanel from "./AnnotationPanel";
import { IconBookmark, IconGrid, IconMoon, IconOutline, IconSettings, IconSun } from "../components/icons";
import { useTheme } from "../stores/appearanceStore";

const SEGMENTS: Array<{ id: DrawerSegment; label: string; icon: ReactNode }> = [
  { id: "outline", label: "大纲", icon: <IconOutline size={14} /> },
  { id: "thumbnails", label: "缩略图", icon: <IconGrid size={14} /> },
  { id: "annotations", label: "批注", icon: <IconBookmark size={14} /> },
];

export default function LeftDrawer({
  tabId,
  onOpenSettings,
}: {
  tabId: string | null;
  onOpenSettings?: () => void;
}) {
  if (tabId === null) {
    return (
      <aside className="wb-left" aria-label="书库导航">
        <LibraryNav />
        <DrawerFooter onOpenSettings={onOpenSettings} />
      </aside>
    );
  }
  return <DocLeftDrawer tabId={tabId} onOpenSettings={onOpenSettings} />;
}

function DrawerFooter({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { resolved, toggle } = useTheme();
  return (
    <div className="wb-drawer-footer">
      <button
        type="button"
        className="wb-footer-btn"
        title={resolved === "dark" ? "切换到浅色主题" : "切换到深色主题"}
        aria-label="切换主题"
        onClick={toggle}
      >
        {resolved === "dark" ? <IconSun size={15} /> : <IconMoon size={15} />}
      </button>
      <span className="wb-drawer-footer-spacer" />
      {onOpenSettings ? (
        <button
          type="button"
          className="wb-footer-btn"
          title="设置"
          aria-label="设置"
          onClick={onOpenSettings}
        >
          <IconSettings size={15} />
        </button>
      ) : null}
    </div>
  );
}

function DocLeftDrawer({ tabId, onOpenSettings }: { tabId: string; onOpenSettings?: () => void }) {
  const ws = useWorkspace();
  const layout = useLayout();
  const seg = layout.drawerSegment;
  const rec = ws.tabs.find((t) => t.id === tabId);
  const adapter: AdapterRuntime | null = rec?.adapter ?? null;
  const caps = adapter?.capabilities;
  const available: Record<DrawerSegment, boolean> = {
    outline: !!caps?.outline,
    thumbnails: !!caps?.thumbnails,
    annotations: !!caps?.annotations,
  };

  useEffect(() => {
    if (!caps) return;
    if (!available[seg]) {
      const first = (Object.keys(available) as DrawerSegment[]).find((k) => available[k]);
      if (first) setDrawerSegment(first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caps, seg]);

  return (
    <aside className="wb-left" aria-label="左侧抽屉">
      <div className="wb-drawer-tabs" role="tablist">
        {SEGMENTS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={seg === s.id}
            className={`wb-drawer-tab${seg === s.id ? " is-active" : ""}`}
            disabled={!available[s.id]}
            title={available[s.id] ? s.label : `当前文档不支持${s.label}`}
            onClick={() => setDrawerSegment(s.id)}
          >
            {s.icon}
            <span>{s.label}</span>
          </button>
        ))}
      </div>
      <div className="wb-drawer-body">
        {!adapter || !caps ? (
          <div className="wb-drawer-empty">正在打开…</div>
        ) : seg === "outline" && available.outline ? (
          <OutlineTab tabId={tabId} adapter={adapter} />
        ) : seg === "thumbnails" && available.thumbnails ? (
          <ThumbnailPanel tabId={tabId} adapter={adapter} />
        ) : seg === "annotations" && available.annotations ? (
          <AnnotationPanel tabId={tabId} adapter={adapter} />
        ) : (
          <div className="wb-drawer-empty">切换上方标签查看大纲、缩略图或批注</div>
        )}
      </div>
      <DrawerFooter onOpenSettings={onOpenSettings} />
      <ResizeHandle />
    </aside>
  );
}

function OutlineTab({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const view = useTabView(tabId);
  const [statusState, setStatusState] = useState(() => adapter.getStatus().state);
  const [state, setState] = useState<{
    items: OutlineNode[];
    warnings: string[];
    loading: boolean;
  }>({ items: [], warnings: [], loading: true });

  // 订阅适配器状态：Markdown 解析完成切为 ready 后重新拉取大纲，避免首次打开拿到空目录。
  useEffect(() => {
    setStatusState(adapter.getStatus().state);
    return adapter.subscribe(() => setStatusState(adapter.getStatus().state));
  }, [adapter]);

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    adapter
      .outline()
      .then((res) => {
        if (!cancelled) setState({ items: res.items, warnings: res.warnings, loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ items: [], warnings: [], loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, statusState]);

  return (
    <OutlinePanel
      items={state.items}
      warnings={state.warnings}
      loading={state.loading || statusState === "idle" || statusState === "opening"}
      pageNav={adapter.capabilities.pageNavigation}
      activePage={view.page ?? 0}
      onSelect={(node) => adapter.goToOutline(node)}
    />
  );
}

function ResizeHandle() {
  const startRef = useRef({ x: 0, w: 240 });
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    startRef.current = { x: e.clientX, w: layoutStore.get().leftWidth };
    const onMove = (ev: globalThis.PointerEvent) => {
      setLeftWidth(startRef.current.w + (ev.clientX - startRef.current.x));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("wb-resizing");
    };
    document.body.classList.add("wb-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  return <div className="wb-resize-handle wb-resize-left" title="拖动调整侧栏宽度" onPointerDown={onPointerDown} />;
}