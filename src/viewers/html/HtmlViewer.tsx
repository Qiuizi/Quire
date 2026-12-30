import { useEffect, useMemo, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { invoke } from "@tauri-apps/api/core";
import { ipcM2 } from "../../services/ipcM2";
import { isTauri } from "../../services/env";
import { pickSavePath, api as systemApi } from "../../services/system";
import { toast } from "../../stores/notificationStore";
import { toAppError } from "../../services/errors";
import type { AppErrorPayload } from "../../services/contract";
import type { TextForEditM2 } from "../../services/contractM2";
import CodeMirrorEditor from "../code/CodeMirrorEditor";
import CanvasErrorView from "../../workbench/CanvasErrorView";
import { deleteCodeDraft, getCodeDraft, putCodeDraft } from "../code/codeDraft";
import { getFocusedTabId } from "../../stores/splitStore";
import { htmlToolbarKey, publishHtmlToolbarState, type HtmlToolbarState } from "../../workbench/toolbars/htmlToolbarState";


export interface HtmlPreview {
  url: string; blockedExternal: string[]; strippedScripts: number; encoding: string; title: string | null;
}
export function blockedPillText(p: Pick<HtmlPreview, "blockedExternal" | "strippedScripts">): string {
  const parts: string[] = [];
  if (p.blockedExternal.length) parts.push(`已屏蔽 ${p.blockedExternal.length} 个外部资源`);
  if (p.strippedScripts) parts.push("已移除脚本");
  return parts.join(" · ");
}
export function injectBaseHref(html: string, baseUrl: string): string {
  const tag = `<base href="${baseUrl.replace(/"/g, "&quot;")}">`;
  if (/<base\b/i.test(html)) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${tag}</head>`);
  return `${tag}${html}`;
}

export function classifyLink(href: string, basePath: string): { kind: "anchor" | "external" | "local"; target: string } {
  const h = href.trim();
  if (h.startsWith("#")) return { kind: "anchor", target: h };
  if (/^https?:\/\//i.test(h)) return { kind: "external", target: h };
  if (/^mailto:/i.test(h)) return { kind: "external", target: h };
  if (/^[a-z]+:/i.test(h)) return { kind: "anchor", target: h };
  const clean = h.split("#")[0].split("?")[0];
  const dir = basePath.replace(/[\\/][^\\/]*$/, "");
  const segs = `${dir}/${clean}`.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const s of segs) { if (!s || s === ".") continue; if (s === "..") out.pop(); else out.push(s); }
  return { kind: "local", target: out.join("\\") };
}

export default function HtmlViewer() {
  const adapter = useCurrentAdapter();
  const { docId, rev, path } = adapter.handle;
  const stateKey = htmlToolbarKey(path);
  const [preview, setPreview] = useState<HtmlPreview | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [file, setFile] = useState<TextForEditM2 | null>(null);
  const [view, setView] = useState<"preview" | "source">("preview");
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [pillOpen, setPillOpen] = useState(false);
  const [pendingDraft, setPendingDraft] = useState(false);
  const [saving, setSaving] = useState(false);
  const [docHtml, setDocHtml] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const frameCleanupRef = useRef<(() => void) | null>(null);

  /* Load the sanitized preview HTML so the sandboxed iframe can stay same-origin (no scripts) and links can be intercepted. */
  useEffect(() => {
    let alive = true;
    if (!preview?.url) { setDocHtml(null); return; }
    if (!isTauri || preview.url === "about:blank") { setDocHtml(null); return; }
    void fetch(preview.url)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })
      .then((html) => { if (alive) setDocHtml(injectBaseHref(html, preview.url)); })
      .catch(() => { if (alive) setDocHtml(null); });
    return () => { alive = false; };
  }, [preview?.url]);


  const prepare = async () => {
    if (!isTauri) {
      setPreview({ url: "about:blank", blockedExternal: ["https://cdn.example.com/app.js"], strippedScripts: 2, encoding: "UTF-8", title: "浏览器预览" });
      setFile({ docKey: `html:${path}`, text: "<!doctype html><h1>预览</h1>", encoding: "UTF-8", bom: false, newline: "\n", mixedNewlines: false, fingerprint: "preview", readOnly: false, hadReplacementChars: false });
      setText("<!doctype html><h1>预览</h1>");
      return;
    }
    try {
      const p = await invoke<HtmlPreview>("html_preview_prepare", { docId, rev });
      setPreview(p); setError(null);
    } catch (e) { setError(toAppError(e)); }
  };

  useEffect(() => { void prepare(); }, [docId, rev]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isTauri) return;
      try {
        const f = await ipcM2.readTextForEdit(docId, rev);
        if (!alive) return;
        setFile(f); setText(f.text);
        const d = await getCodeDraft(ipcM2, f.docKey).catch(() => null);
        if (alive && d && d.content !== f.text) setPendingDraft(true);
      } catch { /* source view can retry via prepare error */ }
    })();
    return () => { alive = false; };
  }, [docId, rev]);

  const pill = preview ? blockedPillText(preview) : "";
  const toolbar: HtmlToolbarState = useMemo(() => ({
    view, editing, dirty, showLineNumbers, canEdit: Boolean(file && !file.readOnly), status: error ? "预览失败" : "安全预览",
  }), [view, editing, dirty, showLineNumbers, file, error]);
  useEffect(() => { publishHtmlToolbarState(stateKey, toolbar); }, [stateKey, toolbar]);

  const save = async (asCopy: boolean) => {
    if (!file) return;
    if (isTauri && file.readOnly) { toast("源文件为只读，请另存为副本"); return; }
    if (!isTauri) { setDirty(false); toast("浏览器预览模式不会写入文件"); return; }
    setSaving(true);
    try {
      if (asCopy) {
        const target = await pickSavePath(`${path.replace(/[\\/]/g, "_")}.html`, [{ name: "HTML", extensions: ["html", "htm"] }]);
        if (!target) return;
        await ipcM2.saveTextDocumentAs(docId, rev, target, text, { encoding: file.encoding, newline: file.newline === "\r\n" ? "crlf" : "lf", overwriteExisting: false });
        toast(`已另存为 ${target.split(/[\\/]/).pop()}`);
      } else {
        const r = await ipcM2.saveTextDocument(docId, rev, text, file.fingerprint, { encoding: file.encoding, newline: file.newline });
        await deleteCodeDraft(ipcM2, file.docKey).catch(() => undefined);
        setFile({ ...file, text, fingerprint: r.fingerprint });
        setText(text); setDirty(false);
        toast("已保存");
        await prepare();
      }
    } catch (e) { toast((e as { code?: string })?.code === "READ_ONLY" ? "文件为只读，不能覆盖保存" : "保存失败，草稿已保留"); }
    finally { setSaving(false); }
  };


  useEffect(() => {
    const onCmd = (ev: Event) => {
      const d = (ev as CustomEvent<{ key: string; cmd: string; arg?: unknown }>).detail;
      if (!d || d.key !== stateKey) return;
      if (getFocusedTabId() !== adapter.handle.tabId && adapter.handle.tabId) return;
      if (d.cmd === "preview") { setView("preview"); setEditing(false); }
      else if (d.cmd === "source") setView("source");
      else if (d.cmd === "edit") { setView("source"); setEditing(true); }
      else if (d.cmd === "read") { setEditing(false); }
      else if (d.cmd === "toggle-edit") { setView("source"); setEditing((v) => !v); }
      else if (d.cmd === "aa") setShowLineNumbers((v) => !v);
      else if (d.cmd === "save") void save(false);
      else if (d.cmd === "save-as") void save(true);
      else if (d.cmd === "open-browser") void openInBrowser();
    };
    const onOpen = async () => { await prepare(); };
    window.addEventListener("quire:html-command", onCmd);
    window.addEventListener("quire:html-refresh", onOpen as EventListener);
    return () => { window.removeEventListener("quire:html-command", onCmd); window.removeEventListener("quire:html-refresh", onOpen as EventListener); };
  }, [stateKey, file, text, path, docId, rev]);

  /* Attach click interception inside the same-origin srcDoc iframe (scripts remain disabled by sandbox). */
  const bindFrameLinks = () => {
    frameCleanupRef.current?.();
    frameCleanupRef.current = null;
    let doc: Document | null = null;
    try { doc = iframeRef.current?.contentDocument ?? null; } catch { doc = null; }
    if (!doc) return;
    const onClick = async (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const info = classifyLink(a.getAttribute("href") ?? "", path);
      if (info.kind === "anchor") {
        let id = info.target.slice(1);
        try { id = decodeURIComponent(id); } catch { /* keep raw id */ }
        const target = (id ? doc?.getElementById(id) : null) ?? doc?.querySelector(`a[name="${id.replace(/"/g, "\\\"")}"]`) ?? null;
        try { target?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* ignore */ }
        return;
      }
      if (info.kind === "external") {
        if (!window.confirm(`将在系统浏览器中打开 ${info.target}？`)) return;
        await systemApi.openExternal(info.target).catch(() => toast("无法打开系统浏览器"));
      } else {
        if (!window.confirm(`将打开本地文件：${info.target}？`)) return;
        window.dispatchEvent(new CustomEvent("quire:open-local-link", { detail: { path: info.target } }));
      }
    };
    const onSubmit = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("submit", onSubmit, true);
    frameCleanupRef.current = () => {
      try { doc?.removeEventListener("click", onClick, true); doc?.removeEventListener("submit", onSubmit, true); } catch { /* ignore */ }
    };
  };
  useEffect(() => () => { frameCleanupRef.current?.(); }, []);

  const openInBrowser = async () => {
    if (!preview) return;
    if (!window.confirm(`将在系统浏览器中打开 ${preview.url}？`)) return;
    await systemApi.openExternal(preview.url).catch(() => toast("无法打开系统浏览器"));
  };

  if (error) return <CanvasErrorView error={error} actions={{ retry: () => void prepare(), home: () => undefined, relocate: () => undefined, openTabs: () => { setError(null); setView("source"); }, reveal: () => undefined }} />;
  if (!preview && !file) return <div className="html-loading">正在准备安全预览…</div>;

  return (
    <div className="html-viewer" data-view={view} data-editing={editing ? "true" : "false"} style={{ height: "100%", width: "100%", position: "relative", display: "flex", flexDirection: editing ? "row" : "column" }}>
      {pendingDraft ? <div className="m3-code-draft-banner">发现未保存草稿 · 恢复 / 丢弃<button onClick={() => { setView("source"); setPendingDraft(false); }}>恢复</button></div> : null}
      <div className="html-preview-wrap" style={{ flex: 1, minHeight: 0, position: "relative", display: view === "preview" || editing ? "block" : "none" }}>
        {preview ? <iframe ref={iframeRef} className="html-frame" title={preview.title ?? "HTML 安全预览"} srcDoc={docHtml ?? undefined} src={docHtml ? undefined : preview.url} sandbox="allow-same-origin" referrerPolicy="no-referrer" onLoad={bindFrameLinks} style={{ width: "100%", height: "100%", border: 0, background: "#fff" }} /> : <div className="html-empty">尚无安全预览，保存源码后将刷新。</div>}
        {pill ? (
          <button type="button" className="html-pill" aria-expanded={pillOpen} onClick={() => setPillOpen((v) => !v)} style={{ position: "absolute", right: 16, bottom: 16 }}>{pill}</button>
        ) : null}
        {pillOpen && preview ? (
          <div className="html-pill-pop" role="dialog" aria-label="已拦截的资源" style={{ position: "absolute", right: 16, bottom: 56, maxWidth: 420, maxHeight: 240, overflow: "auto" }}>
            <div>{preview.blockedExternal.length} 个外部资源（只读）</div>
            <ul>{preview.blockedExternal.map((u) => <li key={u}>{u}</li>)}</ul>
            {preview.strippedScripts ? <div>已移除 {preview.strippedScripts} 处脚本/事件属性</div> : null}
          </div>
        ) : null}
      </div>
      {view === "source" ? (
        <div className="html-source-pane" style={{ flex: editing ? 1 : 1, minHeight: 0, display: editing ? "flex" : "block", flexDirection: "row" }}>
          <div style={{ flex: 1, minWidth: 0, height: "100%" }}>
            <CodeMirrorEditor value={text} language="html" readOnly={!editing} showLineNumbers={showLineNumbers} compact={false}
              onChange={editing ? (v) => { setText(v); setDirty(v !== (file?.text ?? "")); if (file) void putCodeDraft(ipcM2, file.docKey, v, file.fingerprint); } : undefined}
              onSave={(asCopy) => { if (editing) void save(asCopy); }} />
          </div>
        </div>
      ) : null}
    </div>
  );
}


