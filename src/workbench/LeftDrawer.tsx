import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import LibraryNav from "../library/LibraryNav";
import type { AdapterRuntime, DrawerSegment, OutlineNode } from "../viewers/adapter";
import { layoutStore, useLayout, setDrawerSegment, setLeftWidth } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useTabView } from "../stores/viewerStore";
import OutlinePanel from "./OutlinePanel";
import ThumbnailPanel from "./ThumbnailPanel";
import AnnotationPanel from "./AnnotationPanel";
import { IconBookmark, IconGrid, IconOutline } from "../components/icons";

const SEGMENTS: Array<{ id: DrawerSegment; label: string; icon: ReactNode }> = [
  { id: "outline", label: "大纲", icon: <IconOutline size={14} /> },
  { id: "thumbnails", label: "缩略图", icon: <IconGrid size={14} /> },
  { id: "annotations", label: "批注", icon: <IconBookmark size={14} /> },
];

export default function LeftDrawer({ tabId }: { tabId: string | null }) {
  if (tabId === null) {
    return (
      <aside className="wb-left" aria-label="书库导航">
        <LibraryNav />
      </aside>
    );
  }
  return <DocLeftDrawer tabId={tabId} />;
}

function DocLeftDrawer({ tabId }: { tabId: string }) {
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
      <ResizeHandle />
    </aside>
  );
}

function OutlineTab({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const view = useTabView(tabId);
  const [state, setState] = useState<{
    items: OutlineNode[];
    warnings: string[];
    loading: boolean;
  }>({ items: [], warnings: [], loading: true });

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
  }, [adapter]);

  return (
    <OutlinePanel
      items={state.items}
      warnings={state.warnings}
      loading={state.loading}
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