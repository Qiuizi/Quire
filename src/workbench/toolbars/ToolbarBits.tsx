import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AdapterRuntime } from "../../viewers/adapter";
import { IconClose, IconInfo, IconSearch, IconSettings } from "../../components/icons";
import { useLayout, toggleInspectorTab } from "../../stores/layoutStore";
import { setSearch, useTabView } from "../../stores/viewerStore";
import TypographyPanel from "../TypographyPanel";

export function ToolbarBtn({
  active,
  disabled,
  title,
  onClick,
  children,
  className = "",
}: {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`wb-tb-btn${active ? " is-active" : ""}${className ? ` ${className}` : ""}`}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function ToolbarSep() {
  return <span className="wb-tb-sep" aria-hidden="true" />;
}

export function RightActions({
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
  const caps = adapter.capabilities;
  const [aaOpen, setAaOpen] = useState(false);
  const aaBtnRef = useRef<HTMLButtonElement | null>(null);
  const aaPopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAaOpen(false);
  }, [tabId]);

  useEffect(() => {
    if (!aaOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.stopPropagation();
        setAaOpen(false);
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (aaPopRef.current?.contains(t) || aaBtnRef.current?.contains(t)) return;
      setAaOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [aaOpen]);

  const rect = aaOpen ? aaBtnRef.current?.getBoundingClientRect() : undefined;
  const popW = 288;
  const popLeft = rect
    ? Math.max(12, Math.min(rect.left + rect.width / 2 - popW / 2, window.innerWidth - popW - 12))
    : Math.max(12, window.innerWidth - 420);
  const popTop = rect ? rect.bottom + 10 : 92;

  return (
    <>
      {caps.search ? (
        <ToolbarBtn
          active={view.searchOpen}
          title="在文档中查找"
          onClick={() => setSearch(tabId, { searchOpen: !view.searchOpen })}
        >
          <IconSearch size={15} />
        </ToolbarBtn>
      ) : null}
      {caps.typography ? (
        <button
          ref={aaBtnRef}
          type="button"
          className={`wb-tb-btn${aaOpen || (layout.rightOpen && layout.inspectorTab === "typography") ? " is-active" : ""}`}
          title="排印与纸感"
          aria-expanded={aaOpen}
          onClick={() => setAaOpen((v) => !v)}
        >
          <span className="wb-aa">Aa</span>
        </button>
      ) : null}
      <ToolbarBtn
        active={layout.rightOpen && layout.inspectorTab === "info"}
        title="文档信息"
        onClick={() => toggleInspectorTab("info")}
      >
        <IconInfo size={15} />
      </ToolbarBtn>
      <ToolbarBtn title="设置" onClick={onOpenSettings}>
        <IconSettings size={15} />
      </ToolbarBtn>

      {aaOpen
        ? createPortal(
            <div
              ref={aaPopRef}
              className="wb-aa-popover"
              role="dialog"
              aria-label="排印与纸感"
              style={{ top: popTop, left: popLeft }}
            >
              <div className="wb-aa-popover-head">
                <span>排印与纸感</span>
                <button
                  type="button"
                  className="wb-aa-popover-close"
                  aria-label="关闭排印面板"
                  onClick={() => setAaOpen(false)}
                >
                  <IconClose size={12} />
                </button>
              </div>
              <TypographyPanel tabId={tabId} adapter={adapter} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}