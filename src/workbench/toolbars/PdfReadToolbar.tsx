import { useEffect, useState } from "react";
import {
  IconBookmark,
  IconChevronLeft,
  IconChevronRight,
  IconMinus,
  IconPlus,
  IconSidebar,
} from "../../components/icons";
import { addBookmark } from "../../lib/bookmarks";
import { legacyKind } from "../../lib/kind";
import { toast } from "../../stores/notificationStore";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import { patchTab, useTabView } from "../../stores/viewerStore";
import { clampPage } from "../../viewers/pdf/pageWindow";
import type { AdapterRuntime } from "../../viewers/adapter";
import { RightActions, ToolbarBtn, ToolbarSep } from "./ToolbarBits";

function clampZoom(z: number): number {
  return Math.min(4, Math.max(0.25, Math.round(z * 100) / 100));
}

export default function PdfReadToolbar({
  tabId,
  adapter,
  onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const view = useTabView(tabId);
  const layout = useLayout();
  const total = view.pageCount ?? adapter.location().pageCount ?? 0;
  const page = clampPage(view.page ?? 0, Math.max(1, total));
  const [input, setInput] = useState(String(page + 1));

  useEffect(() => {
    setInput(String(page + 1));
  }, [page]);

  const commitPage = () => {
    const n = parseInt(input, 10);
    if (Number.isFinite(n) && total > 0) adapter.goToPage(clampPage(n - 1, total));
    setInput(String(clampPage(Number.isFinite(n) ? n - 1 : page, Math.max(1, total)) + 1));
  };

  const addMark = () => {
    const cur = adapter.getCurrentAnchor?.();
    if (!cur) return;
    addBookmark(adapter.handle.path, {
      title: cur.title,
      kind: legacyKind(adapter.handle.kind),
      anchor: cur.anchor,
    });
    toast(`已添加书签：${cur.title}`);
  };

  const zoomPct = Math.round((view.zoom || 1) * 100);

  return (
    <>
      <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}>
        <IconSidebar size={15} />
      </ToolbarBtn>
      <span className="wb-tb-title" title={adapter.handle.path}>{adapter.handle.path.split(/[\\/]/).pop()}</span>
      <ToolbarSep />
      <ToolbarBtn title="上一页" disabled={page <= 0} onClick={() => adapter.goToPage(page - 1)}>
        <IconChevronLeft size={15} />
      </ToolbarBtn>
      <div className="wb-tb-page">
        <input
          className="wb-tb-page-input"
          aria-label="页码"
          inputMode="numeric"
          value={input}
          onChange={(e) => setInput(e.target.value.replace(/[^\d]/g, ""))}
          onBlur={commitPage}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commitPage();
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="wb-tb-page-total">/ {Math.max(1, total)}</span>
      </div>
      <ToolbarBtn title="下一页" disabled={page >= total - 1} onClick={() => adapter.goToPage(page + 1)}>
        <IconChevronRight size={15} />
      </ToolbarBtn>
      <ToolbarSep />
      <ToolbarBtn title="缩小" onClick={() => adapter.setZoom(clampZoom((view.zoom || 1) - 0.1))}>
        <IconMinus size={14} />
      </ToolbarBtn>
      <button type="button" className="wb-tb-zoom" title="重置为 100%" onClick={() => adapter.setZoom(1)}>
        {zoomPct}%
      </button>
      <ToolbarBtn title="放大" onClick={() => adapter.setZoom(clampZoom((view.zoom || 1) + 0.1))}>
        <IconPlus size={14} />
      </ToolbarBtn>
      <ToolbarBtn
        active={view.fit === "fit-width"}
        title="适合宽度"
        onClick={() => adapter.setZoom("fit-width")}
      >
        <span className="wb-tb-text">适宽</span>
      </ToolbarBtn>
      <ToolbarBtn
        active={view.fit === "fit-page"}
        title="适合整页"
        onClick={() => adapter.setZoom("fit-page")}
      >
        <span className="wb-tb-text">整页</span>
      </ToolbarBtn>
      <ToolbarSep />
      {(["continuous", "single", "double"] as const).map((m) => (
        <ToolbarBtn
          key={m}
          active={view.viewMode === m}
          title={m === "continuous" ? "连续滚动" : m === "single" ? "单页" : "双页"}
          onClick={() => patchTab(tabId, { viewMode: m })}
        >
          <span className="wb-tb-text">{m === "continuous" ? "连续" : m === "single" ? "单页" : "双页"}</span>
        </ToolbarBtn>
      ))}
      <ToolbarBtn
        title={`旋转 90°（当前 ${view.rotation}°）`}
        onClick={() => adapter.setRotation((((view.rotation + 90) % 360) as 0 | 90 | 180 | 270))}
      >
        <span className="wb-tb-text">旋转</span>
      </ToolbarBtn>
      <ToolbarBtn title="添加书签" onClick={addMark}>
        <IconBookmark size={15} />
      </ToolbarBtn>
      <ToolbarBtn disabled title="编辑模式即将推出（M1 为只读）">
        <span className="wb-tb-text">阅读</span>
      </ToolbarBtn>
      <div className="wb-tb-spacer" />
      <RightActions tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />
    </>
  );
}