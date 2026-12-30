import { useEffect, useRef, useState } from "react";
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
import CodeMirrorEditor from "./CodeMirrorEditor";
import { codeViewerBarVisible } from "./codeViewerChrome";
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
  const [hadReplacement, setHadReplacement] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const stateKey = codeToolbarKey(adapter.handle.path);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isTauri) {
        setDetect({ language: "rust", languageName: "Rust", sizeBytes: 0, lineCount: 4, largeFile: false, editable: true, readOnlyReason: null });
        setText("// 浏览器预览\nfn main() {\n    println!(\"Quire\");\n}");
        setStatus("只读预览");
        return;
      }
      try {
        const det = await ipcM3.codeDetect(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        setDetect(det);
        if (det.largeFile) {
          setStatus("只读锁定（大文件）");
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
        const replacement = Boolean(f.hadReplacementChars || f.readOnlyReason === "replacementChars" || det.readOnlyReason === "replacementChars");
        setHadReplacement(replacement);
        if (replacement) setStatus("文件含无法识别的字符，为避免保存时损坏，已锁定为只读");
        else if (!det.editable) setStatus("只读");
        const savedDraft = await getCodeDraft(ipcM2, f.docKey);
        if (alive && !replacement && savedDraft && savedDraft.content !== f.text) setPendingDraft(savedDraft);
      } catch {
        toast("代码文件读取失败");
      }
    })();
    return () => { alive = false; };
  }, [adapter]);

  const canEdit = Boolean(detect && detect.editable && !detect.largeFile && !hadReplacement);
  const compact = (detect?.sizeBytes ?? 0) > 1024 * 1024;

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
      const reason = (e as { details?: { reason?: string } })?.details?.reason;
      const code = (e as { code?: string })?.code;
      if (code === "READ_ONLY" && reason === "replacementChars") {
        setHadReplacement(true);
        setStatus("文件含无法识别的字符，为避免保存时损坏，已锁定为只读");
        toast("文件含无法识别的字符，已锁定为只读，请另存为 UTF-8 副本");
      } else {
        setStatus("保存失败");
        toast(code === "EDIT_LEASE_CONFLICT" ? "另一栏正在编辑此文档" : "保存失败，草稿已保留");
      }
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
    status: canEdit ? status : hadReplacement ? "只读锁定（替换字符）" : (detect?.largeFile ? "只读锁定（大文件）" : status),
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
  }, [stateKey, detect, canEdit, editing, status, dirty, hadReplacement]);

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

  const saveUtf8Copy = async () => {
    if (!isTauri) { toast("浏览器预览模式不会写入文件"); return; }
    const base = (adapter.handle.path.split(/[\\/]/).pop() ?? "code.txt").replace(/\.[^.]+$/, "");
    const target = await pickSavePath(`${base}-utf8-副本.txt`, [{ name: "UTF-8 副本", extensions: ["txt"] }]);
    if (!target) return;
    try {
      await ipcM2.saveTextDocumentAs(adapter.handle.docId, adapter.handle.rev, target, text, {
        encoding: "UTF-8", newline: newline === "\r\n" ? "crlf" : "lf", overwriteExisting: false,
      });
      toast("已另存为 UTF-8 副本（副本中无法识别的字节会变成替换字符 U+FFFD），原文件保持不变");
    } catch (e) {
      toast((e as { code?: string })?.code === "TARGET_EXISTS" ? "目标文件已存在，请换一个文件名" : "另存为 UTF-8 副本失败");
    }
  };

  const onEditorChange = (v: string) => {
    setDraft(v);
    const nextDirty = v !== text;
    setDirty(nextDirty);
    setStatus(nextDirty ? "未保存" : "编辑中");
    if (isTauri) void putCodeDraft(ipcM2, docKey, v, fingerprint);
  };

  return (
    <div className="m3-code-viewer" data-language={detect?.language ?? "plaintext"} data-large-file={detect?.largeFile ? "true" : "false"}>
      {hadReplacement ? (
        <div className="m3-code-replace-banner" role="status">
          <span>文件含无法识别的字符，为避免保存时损坏，已锁定为只读</span>
          <button type="button" onClick={() => void saveUtf8Copy()}>另存为 UTF-8 副本</button>
          <span>副本中无法识别的字节会变成替换字符 U+FFFD，原文件保持不变。</span>
        </div>
      ) : null}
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
          <button type="button" onClick={() => { void deleteCodeDraft(ipcM2, docKey); setPendingDraft(null); }}>
            丢弃
          </button>
        </div>
      ) : null}
      {codeViewerBarVisible(editing) ? (
        <div className="m3-code-bar">
          <span className="m3-code-lang">{hadReplacement ? "只读锁定" : "阅读"}</span>
          <button
            type="button"
            className="m3-code-aa"
            title={showLineNumbers ? "隐藏行号" : "显示行号"}
            aria-pressed={showLineNumbers}
            onClick={() => setShowLineNumbers((v) => !v)}
          >
            Aa
          </button>
        </div>
      ) : null}
      <CodeMirrorEditor
        value={editing ? draft : text}
        language={detect?.language}
        readOnly={!editing || !canEdit}
        showLineNumbers={showLineNumbers}
        compact={compact}
        onChange={editing ? onEditorChange : undefined}
        onSave={(saveAs) => { if (editing) void save(saveAs); }}
      />
      {bom ? <span hidden data-bom="true" /> : null}
    </div>
  );
}
