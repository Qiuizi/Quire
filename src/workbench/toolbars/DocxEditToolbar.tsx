import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconSidebar } from "../../components/icons";
import { toggleLeft, toggleInspectorTab, useLayout } from "../../stores/layoutStore";
import type { AdapterRuntime } from "../../viewers/adapter";

/**
 * D2 locked: DOCX edit Row 2 has exactly 14 controls and only property-level styling.
 * Entries: sidebar, filename, undo, redo, paragraph style, B, I, U, S, align, save pill,
 * read/edit toggle, inspector, more.
 */
export const DOCX_EDIT_TOOLBAR_CONTROLS = [
  "侧栏开关", "文件名", "撤销", "重做", "段落样式", "B", "I", "U", "S",
  "对齐", "列表", "链接", "保存状态", "阅读/编辑", "检查器开关", "更多",
] as const;
export const DOCX_EDIT_TOOLBAR_CONTROL_COUNT = DOCX_EDIT_TOOLBAR_CONTROLS.length;
export const DOCX_PARAGRAPH_STYLES = [
  { id: "Normal", label: "正文" }, { id: "Heading1", label: "标题 1" },
  { id: "Heading2", label: "标题 2" }, { id: "Heading3", label: "标题 3" },
] as const;
export const DOCX_ALIGN_OPTIONS = [
  { id: "left", label: "左对齐" }, { id: "center", label: "居中" },
  { id: "right", label: "右对齐" }, { id: "both", label: "两端对齐" },
] as const;

export interface DocxToolbarActions {
  onUndo?: () => void;
  onRedo?: () => void;
  onStyle?: (styleId: string) => void;
  onBold?: () => void;
  onItalic?: () => void;
  onUnderline?: () => void;
  onStrike?: () => void;
  onAlign?: (align: "left" | "center" | "right" | "both") => void;
  onMode?: () => void;
  onMore?: () => void;
  onSaveAs?: () => void;
  onOverwrite?: () => void;
  overwriteAllowed?: boolean;
  onPrint?: () => void;
  saveState?: "idle" | "saving" | "saved" | "failed";
  listKind?: "bullet" | "numbered" | "none";
  listDisabled?: boolean;
  onList?: (action: "bullet" | "numbered" | "none" | "restart" | "continue") => void;
  onLink?: () => void;
  linkDisabled?: boolean;
}

export default function DocxEditToolbar({ tabId, adapter, actions = {} }: { tabId: string; adapter: AdapterRuntime; actions?: DocxToolbarActions }) {
  const layout = useLayout();
  const [menuOpen, setMenuOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLButtonElement | null>(null);
  const listMenuRef = useRef<HTMLDivElement | null>(null);
  void tabId;
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (menuRef.current?.contains(t) || moreRef.current?.contains(t))) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey); };
  }, [menuOpen]);
  useEffect(() => {
    if (!listOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (listMenuRef.current?.contains(t) || listRef.current?.contains(t))) return;
      setListOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setListOpen(false); };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey); };
  }, [listOpen]);
  const rect = menuOpen ? moreRef.current?.getBoundingClientRect() : null;
  const listRect = listOpen ? listRef.current?.getBoundingClientRect() : null;
  const pickList = (a: "bullet" | "numbered" | "none" | "restart" | "continue") => { setListOpen(false); actions.onList?.(a); };
  return (
    <div className="m3-docx-toolbar" data-control-count={DOCX_EDIT_TOOLBAR_CONTROL_COUNT}>
      <button type="button" className="wb-tb-btn" data-docx-control="侧栏开关" title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></button>
      <span className="wb-tb-title" data-docx-control="文件名" title={adapter.handle.path}>{adapter.handle.path.split(/[\\/]/).pop()}</span>
      <button type="button" className="wb-tb-btn" data-docx-control="撤销" title="撤销" onClick={actions.onUndo}>↶</button>
      <button type="button" className="wb-tb-btn" data-docx-control="重做" title="重做" onClick={actions.onRedo}>↷</button>
      <span className="wb-tb-sep" />
      <select className="m3-docx-select" data-docx-control="段落样式" aria-label="段落样式" defaultValue="Normal" onChange={(e) => actions.onStyle?.(e.target.value)}>
        {DOCX_PARAGRAPH_STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
      <button type="button" className="wb-tb-btn m3-fmt-b" data-docx-control="B" title="加粗" onClick={actions.onBold}>B</button>
      <button type="button" className="wb-tb-btn m3-fmt-i" data-docx-control="I" title="斜体" onClick={actions.onItalic}>I</button>
      <button type="button" className="wb-tb-btn m3-fmt-u" data-docx-control="U" title="下划线" onClick={actions.onUnderline}>U</button>
      <button type="button" className="wb-tb-btn m3-fmt-s" data-docx-control="S" title="删除线" onClick={actions.onStrike}>S</button>
      <select className="m3-docx-select" data-docx-control="对齐" aria-label="对齐" defaultValue="left" onChange={(e) => actions.onAlign?.(e.target.value as "left" | "center" | "right" | "both")}>
        {DOCX_ALIGN_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      <div className="m3-list-split" style={{ display: "inline-flex" }}>
        <button type="button" className={`wb-tb-btn${actions.listKind && actions.listKind !== "none" ? " is-active" : ""}`} data-docx-control="列表" title="项目符号（Ctrl+Shift+8）" disabled={actions.listDisabled} onClick={() => actions.onList?.(actions.listKind === "numbered" ? "numbered" : "bullet")}>≡</button>
        <button ref={listRef} type="button" className="wb-tb-btn" title="列表选项" aria-label="列表选项" aria-expanded={listOpen} disabled={actions.listDisabled} onClick={() => setListOpen((v) => !v)}>▾</button>
      </div>
      <button type="button" className="wb-tb-btn" data-docx-control="链接" title="插入/编辑链接（Ctrl+Shift+K）" disabled={actions.linkDisabled} onClick={() => actions.onLink?.()}>链接</button>
      <button
        type="button"
        className="m3-save-pill"
        data-docx-control="保存状态"
        data-state={actions.saveState ?? "idle"}
        title="默认另存为新文件，不会直接覆盖原 DOCX（Ctrl+S）"
        onClick={() => actions.onSaveAs?.()}
      >
        {actions.saveState === "saving" ? "保存中…" : actions.saveState === "failed" ? "保存失败 · 重试" : actions.saveState === "saved" ? "已保存 · 另存为" : "另存为 · 未保存"}
      </button>
      <button type="button" className="wb-tb-btn" data-docx-control="阅读/编辑" title="切换阅读/编辑" onClick={() => actions.onMode?.()}>阅读</button>
      <button type="button" className="wb-tb-btn" data-docx-control="检查器开关" title="格式与批注" onClick={() => toggleInspectorTab("annotations")}>Aa</button>
      <button
        ref={moreRef}
        type="button"
        className="wb-tb-btn"
        data-docx-control="更多"
        title="更多"
        aria-expanded={menuOpen}
        onClick={() => { setMenuOpen((v) => !v); actions.onMore?.(); }}
      >⋯</button>
      {listOpen && listRect
        ? createPortal(
            <div ref={listMenuRef} className="wb-more-menu m3-more-menu" role="menu" aria-label="列表类型" style={{ position: "fixed", top: listRect.bottom + 6, left: Math.max(8, listRect.left), zIndex: 300 }}>
              <button type="button" role="menuitemradio" aria-checked={actions.listKind === "bullet"} onClick={() => pickList("bullet")}>项目符号</button>
              <button type="button" role="menuitemradio" aria-checked={actions.listKind === "numbered"} onClick={() => pickList("numbered")}>编号</button>
              <button type="button" role="menuitemradio" aria-checked={actions.listKind === "none"} onClick={() => pickList("none")}>无</button>
              <hr />
              <button type="button" role="menuitem" disabled={actions.listKind !== "numbered"} onClick={() => pickList("restart")}>重新开始编号</button>
              <button type="button" role="menuitem" disabled={actions.listKind !== "numbered"} onClick={() => pickList("continue")}>继续编号</button>
            </div>,
            document.body,
          )
        : null}
      {menuOpen && rect
        ? createPortal(
            <div
              ref={menuRef}
              className="wb-more-menu m3-more-menu"
              role="menu"
              aria-label="DOCX 更多操作"
              style={{ position: "fixed", top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right), zIndex: 300 }}
            >
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.onSaveAs?.(); }}>另存为新文档…</button>
              <button type="button" role="menuitem" disabled={actions.overwriteAllowed === false} title={actions.overwriteAllowed === false ? "当前文档受保护，请另存为" : "覆盖前会再次确认"} onClick={() => { setMenuOpen(false); actions.onOverwrite?.(); }}>覆盖原文档…</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.onPrint?.(); }}>打印预览…</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); window.dispatchEvent(new CustomEvent("quire:open-markdown-export", { detail: { tabId: adapter.handle.tabId ?? undefined } })); }}>导出为 Markdown…</button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}


