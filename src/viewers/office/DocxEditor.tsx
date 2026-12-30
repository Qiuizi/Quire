import { useEffect, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM3 } from "../../services/ipcM3";
import type { DocxBlock, DocxEditSession, DocxPatch } from "../../services/contractM3";
import { getDocxEdit, guardReadOnlyPatch, resetDocxEdit, setDocxEdit, setDocxSelectedIndex, useDocxEdit, pushDocxPatch } from "../../stores/docxEditStore";
import { toast } from "../../stores/notificationStore";
import DocxReadOnlyLock from "./DocxReadOnlyLock";
import { docxApplyList, docxChangeListLevel, docxOverwriteFlow, docxSaveAsFlow, type DocxListAction } from "./docxEditActions";
import { getFocusedTabId } from "../../stores/splitStore";

/** M3-C DOCX property-only editor: chunked DocxBlock list, 5s draft sync, save-as default. */
export default function DocxEditor() {
  const adapter = useCurrentAdapter();
  const state = useDocxEdit();
  const [loading, setLoading] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const sessionRef = useRef<DocxEditSession | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const session = await ipcM3.docxEditOpen(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        sessionRef.current = session;
        const page = await ipcM3.docxReadBlocks(session.sessionId, 0, Math.min(200, session.blockCount));
        if (!alive) return;
        setDocxEdit({ session, blocks: page.blocks, patches: [], history: [], historyIndex: -1, dirty: false, saveState: "idle" });
      } catch (e) {
        const code = (e as { code?: string })?.code;
        toast(code === "DOCX_VALIDATION_FAILED" ? "DOCX 无法进入编辑，已保留只读阅读" : "DOCX 编辑会话打开失败");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      const s = sessionRef.current;
      if (s) void ipcM3.docxEditClose(s.sessionId).catch(() => undefined);
      resetDocxEdit();
    };
  }, [adapter]);

  useEffect(() => {
    if (!state.session || !state.dirty) return;
    const timer = window.setInterval(() => {
      const cur = getDocxEdit();
      if (cur.session && cur.dirty) void ipcM3.docxDraftPut(cur.session.sessionId).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [state.session, state.dirty]);

  /* Ctrl+S defaults to docx_save_as; Ctrl+Shift+S overwrite. H: Ctrl+Shift+8/7 lists, Tab/Shift+Tab levels, right-click menu. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "Digit8" || e.key === "*")) { e.preventDefault(); e.stopPropagation(); docxApplyList("bullet"); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "Digit7" || e.key === "&")) { e.preventDefault(); e.stopPropagation(); docxApplyList("numbered"); return; }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) void docxOverwriteFlow();
      else void docxSaveAsFlow(adapter);
    };
    const onListKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      const st = getDocxEdit();
      const b = st.blocks.find((x) => x.paragraphIndex === st.selectedIndex);
      if (!b?.list) return;
      e.preventDefault(); e.stopPropagation();
      docxChangeListLevel(e.shiftKey ? -1 : 1);
    };
    const onCtx = (ev: MouseEvent) => {
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      const t = ev.target as HTMLElement | null;
      const blockEl = t?.closest(".m3-docx-block");
      if (!t?.closest(".m3-docx-editable") || !blockEl) return;
      ev.preventDefault();
      const idx = Number(blockEl.getAttribute("data-paragraph-index"));
      if (Number.isFinite(idx)) setDocxSelectedIndex(idx);
      const r = blockEl.getBoundingClientRect();
      setCtxMenu({ x: r.left + 8, y: r.top + 6 });
    };
    const closeCtx = () => setCtxMenu(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onListKey, true);
    document.addEventListener("contextmenu", onCtx);
    window.addEventListener("pointerdown", closeCtx);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onListKey, true);
      document.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("pointerdown", closeCtx);
    };
  }, [adapter]);

  const editBlock = async (b: DocxBlock, text: string) => {
    if (!state.session) return;
    const patch: DocxPatch = { type: "replaceText", paragraphIndex: b.paragraphIndex, baseTextHash: b.textHash, text };
    const guard = guardReadOnlyPatch(state.blocks, patch);
    if (!guard.ok) { toast("此区域为只读复杂节点，已拦截编辑"); return; }
    try {
      const res = await ipcM3.docxApplyPatches(state.session.sessionId, [patch]);
      const changed = new Map(res.changed.map((x) => [x.paragraphIndex, x]));
      setDocxEdit({ blocks: state.blocks.map((x) => changed.get(x.paragraphIndex) ?? x) });
      pushDocxPatch(patch);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      toast(code === "DOCX_READ_ONLY_NODE" ? "此区域包含复杂排版对象，为保护原件已设为只读" : "修改未应用，原文件未动");
    }
  };

  if (loading) return <div className="docx-editor-loading">正在载入 DOCX 编辑会话…</div>;
  if (!state.session) return <div className="docx-editor-loading">无法进入 DOCX 编辑，请阅读模式查看。</div>;
  return (
    <div className="m3-docx-editor" data-block-count={state.blocks.length}>
      {ctxMenu ? (
        <div className="wb-more-menu m3-more-menu" role="menu" aria-label="段落上下文菜单" style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, zIndex: 320 }} onPointerDown={(e) => e.stopPropagation()}>
          {(["bullet", "numbered", "none"] as DocxListAction[]).map((a) => (
            <button key={a} type="button" role="menuitemradio" aria-checked={(state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind ?? "none") === a} onClick={() => { setCtxMenu(null); docxApplyList(a); }}>
              {a === "bullet" ? "项目符号" : a === "numbered" ? "编号" : "无"}
            </button>
          ))}
          <hr />
          <button type="button" role="menuitem" disabled={state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind !== "numbered"} onClick={() => { setCtxMenu(null); docxApplyList("restart"); }}>重新开始编号</button>
          <button type="button" role="menuitem" disabled={state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind !== "numbered"} onClick={() => { setCtxMenu(null); docxApplyList("continue"); }}>继续编号</button>
        </div>
      ) : null}
      {!state.session.editable ? <div className="m3-docx-readonly-banner" role="status">当前文档以只读方式打开：{state.session.readOnlyReason ?? "受保护"}</div> : null}
      {state.blocks.map((b) => b.editable ? (
        <div key={b.paragraphIndex} className={`m3-docx-block m3-docx-${b.kind}${state.selectedIndex === b.paragraphIndex ? " is-selected" : ""}`} data-paragraph-index={b.paragraphIndex} data-list-kind={b.list?.listKind ?? "none"} data-list-level={b.list?.level ?? 0} data-heading={b.headingLevel ?? undefined} onMouseDown={() => setDocxSelectedIndex(b.paragraphIndex)}>
          <div
            className="m3-docx-editable"
            contentEditable={state.session?.editable ?? false}
            suppressContentEditableWarning
            spellCheck={false}
            onFocus={() => setDocxSelectedIndex(b.paragraphIndex)}
            onBlur={(e) => {
              const next = e.currentTarget.textContent ?? "";
              if (next !== b.text) void editBlock(b, next);
            }}
          >{b.text}</div>
        </div>
      ) : (
        <DocxReadOnlyLock key={b.paragraphIndex} onBlocked={() => toast("此区域包含复杂排版对象，为保护原件已设为只读，导出时将完整保留")}>
          <div className="m3-docx-block m3-docx-locked" data-reasons={b.readOnlyReasons.join(",")}>{b.text}</div>
        </DocxReadOnlyLock>
      ))}
    </div>
  );
}




