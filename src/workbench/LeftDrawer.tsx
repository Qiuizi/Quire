import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import LibraryNav from "../library/LibraryNav";
import type { AdapterRuntime, DrawerSegment, OutlineNode } from "../viewers/adapter";
import { layoutStore, useLayout, setDrawerSegment, setLeftWidth } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useTabView } from "../stores/viewerStore";
import OutlinePanel from "./OutlinePanel";
import ThumbnailPanel from "./ThumbnailPanel";
import AnnotationPanel from "./AnnotationPanel";
import { DocxOutlineTab, SheetTab, SlidesTab } from "./drawers/OfficeMetaTabs";
import { IconBookmark, IconGrid, IconMoon, IconOutline, IconSettings, IconSheet, IconSlide, IconSun } from "../components/icons";
import { useTheme } from "../stores/appearanceStore";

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
        <button type="button" className="wb-footer-btn" title="设置" aria-label="设置" onClick={onOpenSettings}>
          <IconSettings size={15} />
        </button>
      ) : null}
    </div>
  );
}

interface SegmentDef {
  id: DrawerSegment;
  label: string;
  icon: ReactNode;
}

function DocLeftDrawer({ tabId, onOpenSettings }: { tabId: string; onOpenSettings?: () => void }) {
  const ws = useWorkspace();
  const layout = useLayout();
  const seg = layout.drawerSegment;
  const rec = ws.tabs.find((t) => t.id === tabId);
  const adapter: AdapterRuntime | null = rec?.adapter ?? null;
  const caps = adapter?.capabilities;
  const officeKind = adapter && (adapter.kind === "docx" || adapter.kind === "pptx" || adapter.kind === "xlsx") ? adapter.kind : null;
  const navKind =
    adapter?.navigationKind ?? (caps?.outline ? "outline" : caps?.thumbnails ? "thumbnails" : "none");

  /* M2: segment set follows adapter.navigationKind (大纲 / 缩略图 / 幻灯片 / 工作表 / 批注入口).
     PDF exposes both outline and thumbnails (thumbnail tab hosts the 页面管理 switch), so build
     segments from the capability flags instead of choosing only one primary surface. */
  const segments = useMemo<SegmentDef[]>(() => {
    const out: SegmentDef[] = [];
    if (officeKind === "xlsx") {
      out.push({ id: "outline", label: "工作表", icon: <IconSheet size={14} /> });
    } else if (navKind === "slides") {
      out.push({ id: "thumbnails", label: "幻灯片", icon: <IconSlide size={14} /> });
    } else {
      if (caps?.outline || navKind === "outline") {
        out.push({ id: "outline", label: "大纲", icon: <IconOutline size={14} /> });
      }
      if (caps?.thumbnails) {
        out.push({ id: "thumbnails", label: "缩略图", icon: <IconGrid size={14} /> });
      }
    }
    if (caps?.annotations) {
      out.push({ id: "annotations", label: "批注", icon: <IconBookmark size={14} /> });
    }
    return out;
  }, [navKind, officeKind, caps?.outline, caps?.thumbnails, caps?.annotations]);

  const preferredSeg = (): DrawerSegment => {
    if (navKind === "slides" || navKind === "thumbnails") return "thumbnails";
    if (navKind === "outline" || navKind === "sheets") return "outline";
    return segments[0]?.id ?? "annotations";
  };

  useEffect(() => {
    if (!adapter) return;
    setDrawerSegment(preferredSeg());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, navKind]);

  useEffect(() => {
    if (!adapter) return;
    if (!segments.some((s) => s.id === seg) && segments.length > 0) {
      setDrawerSegment(segments[0].id);
    }
  }, [adapter, seg, segments]);

  const currentAvailable = segments.some((s) => s.id === seg);

  return (
    <aside className="wb-left" aria-label="左侧抽屉">
      <div className="wb-drawer-tabs" role="tablist">
        {segments.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={seg === s.id}
            className={`wb-drawer-tab${seg === s.id ? " is-active" : ""}`}
            title={s.label}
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
        ) : !currentAvailable ? (
          <div className="wb-drawer-empty">当前文档没有可显示的目录或批注</div>
        ) : seg === "outline" && officeKind === "docx" ? (
          <DocxOutlineTab adapter={adapter} />
        ) : seg === "outline" && officeKind === "xlsx" ? (
          <SheetTab tabId={tabId} adapter={adapter} />
        ) : seg === "outline" && caps.outline ? (
          <OutlineTab tabId={tabId} adapter={adapter} />
        ) : seg === "thumbnails" && navKind === "slides" ? (
          <SlidesTab tabId={tabId} adapter={adapter} />
        ) : seg === "thumbnails" && caps.thumbnails ? (
          <ThumbnailPanel tabId={tabId} adapter={adapter} />
        ) : seg === "annotations" && caps.annotations ? (
          <AnnotationPanel />
        ) : (
          <div className="wb-drawer-empty">当前文档不支持此视图</div>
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