import { useEffect, useMemo, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM2 } from "../../services/ipcM2";
import { ipcM3 } from "../../services/ipcM3";
import { isTauri } from "../../services/env";
import { pickSavePath } from "../../services/system";
import { toast } from "../../stores/notificationStore";
import { getFocusedTabId } from "../../stores/splitStore";
import { savedToast } from "../../lib/savePaneToast";
import type { CodeDetectResult } from "../../services/contractM3";
import type { DraftM2 } from "../../services/contractM2";
import { deleteCodeDraft, getCodeDraft, putCodeDraft } from "./codeDraft";
import { tokenizeCodeLine } from "./syntax";
import {
  codeToolbarKey,
  publishCodeToolbarState,
  requestCodeToolbarState,
  type CodeToolbarState,
} from "../../workbench/toolbars/codeToolbarState";

/** M3-C code viewer: monospace + faint line numbers + low-saturation tokens; lightweight edit unless large file. */
export default function CodeViewer() {
  const adapter = useCurrentAdapter();
  const [detect, setDetect] = useState<CodeDetectResult | null>(null);
  const [text, setText] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [bom, setBom] = useState(false);
  const [encoding, setEncoding] = useState("UTF-8");
  const [newline, setNewline] = useState("\n");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("只读预览");
  const [dirty, setDirty] = useState(false);
  const [docKey, setDocKey] = useState("");
  const [pendingDraft, setPendingDraft] = useState<DraftM2 | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stateKey = codeToolbarKey(adapter.handle.path);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isTauri) {
        setDetect({ language: "plaintext", languageName: "纯文本", sizeBytes: 0, lineCount: 3, largeFile: false, editable: true, readOnlyReason: null });
        setText("// 浏览器预览\nfn main() {\n    println!(\"Quire\");\n}");
        setStatus("只读预览");
        return;
      }
      try {
        const det = await ipcM3.codeDetect(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        setDetect(det);
        if (det.largeFile || !det.editable) {
          setStatus(det.largeFile ? "只读锁定（大文件）" : "只读");
          try {
            const identity = await ipcM2.documentResolve(adapter.handle.docId, adapter.handle.rev);
            if (alive) setDocKey(identity.docKey);
          } catch { /* docKey only needed for draft editing */ }
          return;
        }
        const f = await ipcM2.readTextForEdit(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        setText(f.text);
        setFingerprint(f.fingerprint);
        setBom(f.bom);
        setEncoding(f.encoding);
        setNewline(f.newline === "crlf" ? "\r\n" : f.newline === "cr" ? "\r" : "\n");
        setDocKey(f.docKey);
        const savedDraft = await getCodeDraft(ipcM2, f.docKey);
        if (alive && savedDraft && savedDraft.content !== f.text) setPendingDraft(savedDraft);
      } catch {
        toast("代码文件读取失败");
      }
    })();
    return () => { alive = false; };
  }, [adapter]);

  const lines = useMemo(() => text.split(/\r\n|\r|\n/), [text]);
  const canEdit = Boolean(detect && detect.editable && !detect.largeFile);

  const toggleEdit = async () => {
    if (!canEdit) return;
    if (!editing) {
      if (!dirty) setDraft(text);
      setEditing(true);
      setStatus("编辑中");
      adapter.setMode("edit");
      const content = dirty ? draft : text;
      try { if (isTauri) await putCodeDraft(ipcM2, docKey, content, fingerprint); } catch { /* draft best effort */ }
    } else {
      setEditing(false);
      adapter.setMode("read");
      setStatus(dirty ? "未保存" : "只读预览");
    }
  };

  const save = async (as: boolean) => {
    if (!canEdit) return;
    const savingText = draft;
    if (!isTauri) {
      setText(savingText);
      setDirty(false);
      setEditing(false);
      adapter.setMode("read");
      setStatus("已保存");
      toast(savedToast(adapter.handle.tabId, adapter.handle.path.split(/[\\/]/).pop() ?? "代码"));
      return;
    }
    try {
      setStatus("保存中");
      if (as || !fingerprint) {
        const target = await pickSavePath(adapter.handle.path.split(/[\\/]/).pop() ?? "code.txt", [{ name: "源文件", extensions: ["*"] }]);
        if (!target) { setStatus(dirty ? "未保存" : "编辑中"); return; }
        await ipcM2.saveTextDocumentAs(adapter.handle.docId, adapter.handle.rev, target, savingText, { encoding, newline: newline === "\r\n" ? "crlf" : "lf", overwriteExisting: false });
      } else {
        await ipcM2.saveTextDocument(adapter.handle.docId, adapter.handle.rev, savingText, fingerprint, { encoding, newline: newline === "\r\n" ? "crlf" : "lf" });
      }
      setText(savingText);
      setDirty(false);
      try { await deleteCodeDraft(ipcM2, docKey); } catch { /* ignore */ }
      setStatus("已保存");
      toast(savedToast(adapter.handle.tabId, adapter.handle.path.split(/[\\/]/).pop() ?? "代码"));
      setEditing(false);
      adapter.setMode("read");
    } catch (e) {
      setStatus("保存失败");
      toast((e as { code?: string })?.code === "EDIT_LEASE_CONFLICT" ? "另一栏正在编辑此文档" : "保存失败，草稿已保留");
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.defaultPrevented) return;
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      if (e.key.toLowerCase() === "e" && canEdit) { e.preventDefault(); void toggleEdit(); }
      if (e.key.toLowerCase() === "s" && editing) { e.preventDefault(); void save(!e.shiftKey ? false : true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* M3-Fix: path-keyed state bus; never misses an early toolbar mount or mixes split panes. */
  const toolbarState: CodeToolbarState = {
    languageName: detect?.languageName ?? "代码",
    canEdit,
    editing,
    status: canEdit ? status : (detect?.largeFile ? "只读锁定（大文件）" : status),
    largeFile: Boolean(detect?.largeFile),
    dirty,
  };
  const toolbarStateRef = useRef(toolbarState);
  toolbarStateRef.current = toolbarState;
  const publishState = () => publishCodeToolbarState(stateKey, toolbarStateRef.current);
  useEffect(() => {
    publishState();
    const onRequest = (ev: Event) => {
      const detail = (ev as CustomEvent<{ key?: string }>).detail;
      if (detail?.key && detail.key !== stateKey) return;
      publishState();
    };
    window.addEventListener("quire:code-state-request", onRequest);
    return () => window.removeEventListener("quire:code-state-request", onRequest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey, detect, canEdit, editing, status, dirty]);

  /* M3-Wire: Row 2 CodeEditToolbar drives this viewer through window commands; commands are path-targeted. */
  useEffect(() => {
    const onCmd = (ev: Event) => {
      const detail = (ev as CustomEvent<{ cmd?: string; key?: string }>).detail;
      if (!detail) return;
      if (detail.key && detail.key !== stateKey) return;
      if (detail.cmd === "toggle-edit") void toggleEdit();
      else if (detail.cmd === "save") void save(false);
      else if (detail.cmd === "save-as") void save(true);
    };
    window.addEventListener("quire:code-command", onCmd);
    return () => window.removeEventListener("quire:code-command", onCmd);
  });
  useEffect(() => {
    // Ask any mounted toolbar to pull our latest state when this viewer appears after the toolbar.
    requestCodeToolbarState(stateKey);
  }, [stateKey]);

  return (
    <div className="m3-code-viewer" data-language={detect?.language ?? "plaintext"} data-large-file={detect?.largeFile ? "true" : "false"}>
      {pendingDraft ? (
        <div className="m3-code-draft-banner" role="status">
          <span>发现未保存草稿 · 恢复 / 丢弃</span>
          <button
            type="button"
            className="m3-btn-primary"
            onClick={() => {
              setDraft(pendingDraft.content);
              const nextDirty = pendingDraft.content !== text;
              setDirty(nextDirty);
              setEditing(true);
              adapter.setMode("edit");
              setStatus(nextDirty ? "未保存" : "编辑中");
              setPendingDraft(null);
            }}
          >
            恢复
          </button>
          <button
            type="button"
            onClick={() => {
              void deleteCodeDraft(ipcM2, docKey);
              setPendingDraft(null);
            }}
          >
            丢弃
          </button>
        </div>
      ) : null}
      {editing ? (
        <textarea
          ref={textareaRef}
          className="m3-code-textarea"
          spellCheck={false}
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            const nextDirty = v !== text;
            setDirty(nextDirty);
            setStatus(nextDirty ? "未保存" : "编辑中");
            if (isTauri) void putCodeDraft(ipcM2, docKey, v, fingerprint);
          }}
        />
      ) : (
        <pre className="m3-code-pre"><code>{lines.map((line, i) => (
          <span key={i} className="m3-code-line">
            <span className="m3-code-ln" aria-hidden="true">{i + 1}</span>
            <span className="m3-code-src">{tokenizeCodeLine(line).map((t, j) => <span key={j} className={`tok-${t.cls}`}>{t.text}</span>)}</span>
          </span>
        ))}</code></pre>
      )}
      {bom ? <span hidden data-bom="true" /> : null}
    </div>
  );
}

