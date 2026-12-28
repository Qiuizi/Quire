import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { FlowAdapter } from "../shared/flowAdapter";
import { renderMarkdown } from "../markdown/markdown";
import { highlightMarkdownSource } from "./mdSource";
import { draftPutNow, getEditState, setEditViewMode, updateEditText, useEditState } from "../../stores/editStore";
import ExternalChangeBanner from "../../workbench/overlays/ExternalChangeBanner";
import { buildCompanionQuote, insertQuoteAtCursor, parseQuireOpenLink } from "../../workbench/companion/companionQuote";
import { consumeCompanionQuote } from "../../workbench/companion/companionQuoteBus";
import { jumpToCompanionBacklink } from "../../workbench/companion/companionBacklink";
import { samePath } from "../../lib/recent";
import { toast } from "../../stores/notificationStore";

/** M2-B 编辑态：源码 / 双栏对照 / 实时预览（所见即所得预览）。 */
export default function FlowEditor({ tabId, adapter }: { tabId: string; adapter: FlowAdapter }) {
  const edit = useEditState(tabId);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const hlRef = useRef<HTMLPreElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const [composing, setComposing] = useState(false);

  /* 双栏源码着色层与透明 textarea 同步滚动，保证字形位置完全一致。 */
  const syncSourceScroll = (): void => {
    const ta = taRef.current;
    const hl = hlRef.current;
    if (!ta || !hl) return;
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
  };
  useEffect(() => {
    syncSourceScroll();
  }, [edit.viewMode, edit.text]);

  /* 进入编辑态时还原阅读锚点比例（±2px 目标）。 */
  useEffect(() => {
    if (!edit.loaded) return;
    const scroller = rootRef.current?.querySelector<HTMLElement>(".flow-edit-scroll");
    if (scroller) scroller.scrollTop = edit.anchorRatio * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit.loaded]);

  /* 实时预览：150ms 防抖，避免长文每次按键重排。 */
  useEffect(() => {
    if (adapter.kind !== "markdown") return;
    const id = window.setTimeout(() => {
      try { setPreviewHtml(renderMarkdown(edit.text).html); } catch { setPreviewHtml(""); }
    }, 150);
    return () => window.clearTimeout(id);
  }, [edit.text, adapter.kind]);

  /* 工具栏格式命令（通过自定义事件解耦，避免编辑器与工具栏直接耦合）。 */
  useEffect(() => {
    const onCmd = (e: Event) => {
      const detail = (e as CustomEvent<{ cmd: string; arg?: string }>).detail;
      if (!detail) return;
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      if (detail.cmd === "undo") { document.execCommand("undo"); return; }
      if (detail.cmd === "redo") { document.execCommand("redo"); return; }
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? 0;
      const value = getEditState(tabId).text;
      const sel = value.slice(start, end);
      const wrap = (before: string, after = before) => {
        const inner = sel || detail.arg || "文本";
        const next = value.slice(0, start) + before + inner + after + value.slice(end);
        updateEditText(tabId, next);
        requestAnimationFrame(() => {
          ta.focus();
          ta.setSelectionRange(start + before.length, start + before.length + inner.length);
        });
      };
      const linePrefix = (prefix: string) => {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        const next = value.slice(0, lineStart) + prefix + value.slice(lineStart);
        updateEditText(tabId, next);
        requestAnimationFrame(() => {
          ta.focus();
          ta.setSelectionRange(start + prefix.length, end + prefix.length);
        });
      };
      switch (detail.cmd) {
        case "bold": wrap("**"); break;
        case "italic": wrap("*"); break;
        case "underline": wrap("<u>", "</u>"); break;
        case "strike": wrap("~~"); break;
        case "code": wrap("`"); break;
        case "h1": linePrefix("# "); break;
        case "h2": linePrefix("## "); break;
        case "h3": linePrefix("### "); break;
        case "h4": linePrefix("#### "); break;
        case "paragraph": linePrefix(""); break;
        case "ul": linePrefix("- "); break;
        case "ol": linePrefix("1. "); break;
        case "task": linePrefix("- [ ] "); break;
        case "quote": linePrefix("> "); break;
        case "link": {
          const text = sel || "链接文字";
          const inserted = `[${text}](https://)`;
          const next = value.slice(0, start) + inserted + value.slice(end);
          updateEditText(tabId, next);
          break;
        }
        case "image": {
          const inserted = `![${sel || "图片说明"}](https://)`;
          const next = value.slice(0, start) + inserted + value.slice(end);
          updateEditText(tabId, next);
          break;
        }
        case "table": {
          const tpl = "\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n|  |  |  |\n";
          const next = value.slice(0, start) + tpl + value.slice(end);
          updateEditText(tabId, next);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("quire:edit-format", onCmd);
    return () => window.removeEventListener("quire:edit-format", onCmd);
  }, [tabId]);

  /* M3-Wire companion quote closure: consume pending quote, insert at cursor (or end), save draft now. */
  useEffect(() => {
    if (!edit.loaded) return;
    const applyPending = () => {
      const pending = consumeCompanionQuote(tabId);
      if (!pending) return;
      const cur = getEditState(tabId);
      const ta = taRef.current;
      const cursor = ta && document.activeElement === ta ? ta.selectionStart : cur.text.length;
      const block = buildCompanionQuote(pending);
      const res = insertQuoteAtCursor(cur.text, cursor, block);
      updateEditText(tabId, res.content);
      void draftPutNow(tabId);
      requestAnimationFrame(() => {
        taRef.current?.focus();
        taRef.current?.setSelectionRange(res.cursor, res.cursor);
      });
      toast("已把摘录引用插入伴读笔记并保存草稿");
    };
    applyPending();
    const onQuote = (ev: Event) => {
      const d = (ev as CustomEvent<{ noteTabId?: string; notePath?: string }>).detail;
      if (!d) return;
      if (d.noteTabId === tabId || (d.notePath && samePath(adapter.handle.path, d.notePath))) applyPending();
    };
    window.addEventListener("quire:companion-quote", onQuote);
    return () => window.removeEventListener("quire:companion-quote", onQuote);
  }, [tabId, edit.loaded, adapter]);

  const onPreviewClick = (e: ReactMouseEvent) => {
    const a = (e.target as HTMLElement | null)?.closest?.("a.md-link-quire") as HTMLAnchorElement | null;
    if (a) {
      e.preventDefault();
      e.stopPropagation();
      const link = parseQuireOpenLink(a.getAttribute("href") ?? "");
      if (link) void jumpToCompanionBacklink(link);
      return;
    }
    if (mode === "wysiwyg") setEditViewMode(tabId, "source");
  };

  const isMarkdown = adapter.kind === "markdown";
  const mode = edit.viewMode;
  const richSource = isMarkdown && mode === "split";
  const sourceHighlight = useMemo(
    () => (richSource ? highlightMarkdownSource(edit.text) : null),
    [richSource, edit.text],
  );
  const preview = useMemo(() => {
    if (!isMarkdown) return null;
    return <div className="md-content" dangerouslySetInnerHTML={{ __html: previewHtml }} />;
  }, [isMarkdown, previewHtml]);

  if (edit.loading) return <div className="flow-loading">正在准备编辑数据…</div>;
  if (edit.error && !edit.loaded) {
    return (
      <div className="flow-loading">
        无法载入编辑数据：{edit.error}
      </div>
    );
  }

  return (
    <div className="flow-edit-root" ref={rootRef}>
      <ExternalChangeBanner tabId={tabId} />
      {!isMarkdown && edit.viewMode !== "source" ? (
        <div className="flow-edit-hint">TXT 编辑使用纯文本模式</div>
      ) : null}
      <div className={`flow-edit-layout mode-${mode}${isMarkdown ? " is-md" : ""}`}>
        {mode !== "wysiwyg" ? (
          <div className="flow-edit-pane flow-edit-source-pane">
            {mode === "split" && isMarkdown ? <div className="flow-edit-pane-label">Markdown 源码</div> : null}
            <div className={`flow-edit-source${composing ? " is-composing" : ""}`}>
              {richSource ? (
                <pre ref={hlRef} className="flow-edit-highlight" aria-hidden="true">
                  {sourceHighlight}
                  {"\n"}
                </pre>
              ) : null}
              <textarea
                ref={taRef}
                className={`flow-edit-textarea ${mode === "source" ? "is-source" : "is-edit"} ${adapter.kind === "text" ? "is-plain" : ""}${richSource ? " is-overlay-source" : ""}`}
                value={edit.text}
                spellCheck={false}
                readOnly={edit.readOnly}
                aria-label="文档编辑区"
                onChange={(e) => updateEditText(tabId, e.target.value)}
                onScroll={richSource ? syncSourceScroll : undefined}
                onCompositionStart={richSource ? () => setComposing(true) : undefined}
                onCompositionEnd={richSource ? () => setComposing(false) : undefined}
              />
            </div>
          </div>
        ) : null}
        {isMarkdown && (mode === "split" || mode === "wysiwyg") ? (
          <div className="flow-edit-pane flow-edit-preview" onClick={onPreviewClick}>
            {mode === "split" ? <div className="flow-edit-pane-label">实时预览</div> : null}
            <div className="paper-sheet markdown-body flow-edit-paper">{preview}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}