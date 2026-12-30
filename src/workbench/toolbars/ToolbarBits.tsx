import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AdapterRuntime } from "../../viewers/adapter";
import { IconClose, IconInfo, IconSearch } from "../../components/icons";
import { useLayout, toggleInspectorTab } from "../../stores/layoutStore";
import { setSearch, useTabView } from "../../stores/viewerStore";
import TypographyPanel from "../TypographyPanel";
import { startExportAnnotatedPdf } from "../pdfExportController";
import { runPrintForTab } from "../print/printMenu";

export function isPrintPreviewDisabled(kind: string): boolean {
  return kind === "pptx";
}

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
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const view = useTabView(tabId);
  const layout = useLayout();
  const caps = adapter.capabilities;
  const [aaOpen, setAaOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const aaBtnRef = useRef<HTMLButtonElement | null>(null);
  const aaPopRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const morePopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAaOpen(false);
    setMoreOpen(false);
  }, [tabId]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setMoreOpen(false); }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (morePopRef.current?.contains(t) || moreBtnRef.current?.contains(t)) return;
      setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", onDown); };
  }, [moreOpen]);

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
  const moreRect = moreOpen ? moreBtnRef.current?.getBoundingClientRect() : null;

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
      <button
        ref={moreBtnRef}
        type="button"
        className={`wb-tb-btn${moreOpen ? " is-active" : ""}`}
        title="更多"
        aria-label="更多"
        aria-expanded={moreOpen}
        onClick={() => setMoreOpen((v) => !v)}
      >⋯</button>
      {moreOpen && moreRect
        ? createPortal(
            <div
              ref={morePopRef}
              className="wb-more-menu"
              role="menu"
              aria-label="更多操作"
              style={{ position: "fixed", top: moreRect.bottom + 6, right: Math.max(8, window.innerWidth - moreRect.right), zIndex: 320 }}
            >
              {adapter.kind === "pptx" ? (
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); window.dispatchEvent(new CustomEvent("quire:start-presenter")); }}>放映</button>
              ) : null}
              <button type="button" role="menuitem" disabled={isPrintPreviewDisabled(adapter.kind)} title={isPrintPreviewDisabled(adapter.kind) ? "PPTX 暂不支持打印预览" : undefined} onClick={() => { setMoreOpen(false); void runPrintForTab(adapter); }}>打印预览… <span className="wb-more-key">Ctrl+P</span></button>
              <button type="button" role="menuitem" disabled={adapter.kind === "pptx"} title={adapter.kind === "pptx" ? "PPTX 暂不支持导出 PDF" : undefined} onClick={() => { setMoreOpen(false); void runPrintForTab(adapter); }}>{adapter.kind === "pptx" ? "导出 PDF…（PPTX 暂不支持）" : "导出 PDF…"}</button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); window.dispatchEvent(new CustomEvent("quire:open-markdown-export", { detail: { tabId: adapter.handle.tabId ?? undefined } })); }}>导出为 Markdown…</button>
              {adapter.kind === "pdf" ? (
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void startExportAnnotatedPdf(adapter); }}>导出带批注的新 PDF…</button>
              ) : null}
            </div>,
            document.body,
          )
        : null}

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
