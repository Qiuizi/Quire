import { useEffect, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM3 } from "../../services/ipcM3";
import type { DocxBlock, DocxEditSession, DocxPatch } from "../../services/contractM3";
import { getDocxEdit, guardReadOnlyPatch, resetDocxEdit, setDocxEdit, setDocxSelectedIndex, useDocxEdit, pushDocxPatch } from "../../stores/docxEditStore";
import { toast } from "../../stores/notificationStore";
import DocxReadOnlyLock from "./DocxReadOnlyLock";
import { docxOverwriteFlow, docxSaveAsFlow } from "./docxEditActions";
import { runPrintForTab } from "../../workbench/print/printMenu";

/** M3-C DOCX property-only editor: chunked DocxBlock list, 5s draft sync, save-as default. */
export default function DocxEditor() {
  const adapter = useCurrentAdapter();
  const state = useDocxEdit();
  const [loading, setLoading] = useState(true);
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

  /* Ctrl+S defaults to docx_save_as; Ctrl+Shift+S asks before overwrite. Never silently overwrites. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) void docxOverwriteFlow();
      else void docxSaveAsFlow(adapter);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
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
      {!state.session.editable ? <div className="m3-docx-readonly-banner" role="status">当前文档以只读方式打开：{state.session.readOnlyReason ?? "受保护"}</div> : null}
      {state.blocks.map((b) => b.editable ? (
        <div key={b.paragraphIndex} className={`m3-docx-block m3-docx-${b.kind}${state.selectedIndex === b.paragraphIndex ? " is-selected" : ""}`} data-heading={b.headingLevel ?? undefined} onMouseDown={() => setDocxSelectedIndex(b.paragraphIndex)}>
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
      <div className="m3-docx-savebar glass" role="group" aria-label="保存方式">
        <span>默认另存为新文件，原 DOCX 不会被直接改写</span>
        <button type="button" className="m3-btn-primary" onClick={() => void docxSaveAsFlow(adapter)}>另存为新文档…</button>
        <button type="button" disabled={!state.session.overwriteAllowed} title={state.session.overwriteAllowed ? "会再次确认" : "当前文档受保护，请另存为"} onClick={() => void docxOverwriteFlow()}>覆盖原文档…</button>
        <button type="button" onClick={() => void runPrintForTab(adapter)}>打印</button>
      </div>
    </div>
  );
}

