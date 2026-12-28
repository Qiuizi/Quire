import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useLibrary } from "../stores/libraryStore";
import { layoutStore, setInspectorTab as setInspLayoutTab, setRightWidth, useLayout, toggleRight, type InspectorTab } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useLibraryItems } from "../library/model";
import type { AdapterRuntime } from "../viewers/adapter";
import DocumentInfoPanel from "./DocumentInfoPanel";
import TypographyPanel from "./TypographyPanel";
import AnnotationInspector from "./AnnotationInspector";
import { IconClose } from "../components/icons";

export default function Inspector({ tabId }: { tabId: string | null }) {
  const ws = useWorkspace();
  const lib = useLibrary();
  const items = useLibraryItems();
  const layout = useLayout();
  const rec = tabId ? ws.tabs.find((t) => t.id === tabId) : null;
  const adapter: AdapterRuntime | null = rec?.adapter ?? null;
  const item = !tabId ? (items.find((i) => i.path === lib.selectedPath) ?? null) : null;
  let activeTab: InspectorTab = layout.inspectorTab;
  if (tabId && !adapter?.capabilities.annotations && activeTab === "annotations") activeTab = "typography";

  useEffect(() => {
    if (tabId && adapter && !adapter.capabilities.annotations && layout.inspectorTab === "annotations") {
      setInspLayoutTab("typography");
    }
  }, [tabId, adapter, layout.inspectorTab]);

  /* M2 reading-mode tab order is fixed: 排印 Aa / 批注与摘录 / 文档信息. */
  const tabs: Array<{ id: InspectorTab; label: string; disabled?: boolean }> = [
    { id: "typography", label: "排印 Aa" },
    { id: "annotations", label: "批注与摘录", disabled: !adapter?.capabilities.annotations },
    { id: "info", label: "文档信息" },
  ];

  return (
    <aside className="wb-right" aria-label="检查器">
      <div className="insp-head">
        {tabId ? (
          <div className="insp-tabs" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                disabled={t.disabled}
                className={`insp-tab${activeTab === t.id ? " is-active" : ""}`}
                onClick={() => setInspLayoutTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="insp-title">文档信息</div>
        )}
        <button type="button" className="insp-close" title="收起检查器" aria-label="收起检查器" onClick={toggleRight}>
          <IconClose size={12} />
        </button>
      </div>
      {tabId ? (
        activeTab === "info" ? (
          <DocumentInfoPanel tabId={tabId} adapter={adapter} />
        ) : activeTab === "typography" ? (
          <TypographyPanel tabId={tabId} adapter={adapter} />
        ) : adapter ? (
          <AnnotationInspector tabId={tabId} adapter={adapter} />
        ) : (
          <div className="insp-empty">没有可显示的文档</div>
        )
      ) : item ? (
        <DocumentInfoPanel tabId={null} adapter={null} item={item} />
      ) : (
        <div className="insp-empty">选中文档后可在这里查看文档信息</div>
      )}
      <RightResizeHandle />
    </aside>
  );
}

function RightResizeHandle() {
  const startRef = useRef({ x: 0, w: 264 });
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    startRef.current = { x: e.clientX, w: layoutStore.get().rightWidth };
    const onMove = (ev: globalThis.PointerEvent) => {
      setRightWidth(startRef.current.w - (ev.clientX - startRef.current.x));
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
  return <div className="wb-resize-handle wb-resize-right" title="拖动调整检查器宽度" onPointerDown={onPointerDown} />;
}