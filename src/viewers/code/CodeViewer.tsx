import { useEffect, useMemo, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM2 } from "../../services/ipcM2";
import { ipcM3 } from "../../services/ipcM3";
import { isTauri } from "../../services/env";
import { pickSavePath } from "../../services/system";
import { toast } from "../../stores/notificationStore";
import type { CodeDetectResult } from "../../services/contractM3";
import { tokenizeCodeLine } from "./syntax";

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
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isTauri) { setDetect({ language: "plaintext", languageName: "纯文本", sizeBytes: 0, lineCount: 3, largeFile: false, editable: true, readOnlyReason: null }); setText("// 浏览器预览\nfn main() {\n    println!(\"Quire\");\n}"); return; }
      try {
        const det = await ipcM3.codeDetect(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        setDetect(det);
        if (det.largeFile || !det.editable) { setStatus("只读锁定（大文件）"); return; }
        const f = await ipcM2.readTextForEdit(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        setText(f.text);
        setFingerprint(f.fingerprint);
        setBom(f.bom);
        setEncoding(f.encoding);
        setNewline(f.newline === "crlf" ? "\r\n" : f.newline === "cr" ? "\r" : "\n");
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
      setDraft(text);
      setEditing(true);
      adapter.setMode("edit");
      try { if (isTauri) await ipcM2.draftPut(adapter.handle.path, text, fingerprint); } catch { /* draft best effort */ }
    } else {
      setEditing(false);
      adapter.setMode("read");
    }
  };

  const save = async (as: boolean) => {
    if (!canEdit) return;
    if (!isTauri) { setText(draft); setEditing(false); return; }
    try {
      setStatus("保存中");
      if (as || !fingerprint) {
        const target = await pickSavePath(adapter.handle.path.split(/[\\/]/).pop() ?? "code.txt", [{ name: "源文件", extensions: ["*"] }]);
        if (!target) { setStatus("未保存"); return; }
        await ipcM2.saveTextDocumentAs(adapter.handle.docId, adapter.handle.rev, target, draft, { encoding, newline: newline === "\r\n" ? "crlf" : "lf", overwriteExisting: false });
        setText(draft);
      } else {
        await ipcM2.saveTextDocument(adapter.handle.docId, adapter.handle.rev, draft, fingerprint, { encoding, newline: newline === "\r\n" ? "crlf" : "lf" });
        setText(draft);
      }
      try { await ipcM2.draftDelete(adapter.handle.path); } catch { /* ignore */ }
      setStatus("已保存");
      setEditing(false);
    } catch (e) {
      setStatus("保存失败");
      toast((e as { code?: string })?.code === "EDIT_LEASE_CONFLICT" ? "另一栏正在编辑此文档" : "保存失败，草稿已保留");
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "e" && canEdit) { e.preventDefault(); void toggleEdit(); }
      if (e.key.toLowerCase() === "s" && editing) { e.preventDefault(); void save(!e.shiftKey ? false : true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* M3-Wire: Row 2 CodeEditToolbar drives this viewer through window commands; state is mirrored back. */
  useEffect(() => {
    const onCmd = (ev: Event) => {
      const cmd = (ev as CustomEvent<{ cmd?: string }>).detail?.cmd;
      if (cmd === "toggle-edit") void toggleEdit();
      else if (cmd === "save") void save(false);
      else if (cmd === "save-as") void save(true);
    };
    window.addEventListener("quire:code-command", onCmd);
    return () => window.removeEventListener("quire:code-command", onCmd);
  });
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("quire:code-state", {
      detail: {
        languageName: detect?.languageName ?? "代码",
        canEdit,
        editing,
        status: canEdit ? status : "只读锁定（大文件）",
        largeFile: Boolean(detect?.largeFile),
      },
    }));
  }, [detect, canEdit, editing, status]);

  return (
    <div className="m3-code-viewer" data-language={detect?.language ?? "plaintext"} data-large-file={detect?.largeFile ? "true" : "false"}>
      {editing ? (
        <textarea
          ref={textareaRef}
          className="m3-code-textarea"
          spellCheck={false}
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setStatus("有修改"); }}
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