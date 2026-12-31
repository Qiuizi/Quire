import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, insertTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting, type LanguageSupport } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { tags } from "@lezer/highlight";
import { css } from "@codemirror/lang-css";
import { cpp } from "@codemirror/lang-cpp";
import { html } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";

export function languageSupport(lang: string | null | undefined): LanguageSupport | null {
  switch ((lang ?? "").toLowerCase()) {
    case "html": return html();
    case "javascript": case "typescript": case "jsx": case "tsx": case "js": case "ts": return javascript({ jsx: true, typescript: true });
    case "python": return python();
    case "rust": return rust();
    case "cpp": case "c": case "c++": return cpp();
    case "java": return java();
    case "json": return json();
    case "css": case "scss": return css();
    case "sql": return sql();
    case "xml": return xml();
    case "markdown": return markdown();
    default: return null;
  }
}

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--code-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--text-tertiary, #888)", fontStyle: "italic" },
  { tag: [tags.typeName, tags.className], color: "var(--code-type, var(--text-primary))" },
  { tag: [tags.tagName, tags.attributeName], color: "var(--code-keyword)" },
]);

export interface CodeMirrorEditorProps {
  value: string;
  language?: string | null;
  readOnly?: boolean;
  showLineNumbers?: boolean;
  compact?: boolean;
  onChange?: (value: string) => void;
  onSave?: (saveAs: boolean) => void;
}

/** Whether a host resize is significant enough to ask CodeMirror to re-measure its viewport. */
export function shouldRemeasureCodeMirror(prevWidth: number, prevHeight: number, width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false;
  return Math.abs(width - prevWidth) >= 0.5 || Math.abs(height - prevHeight) >= 0.5;
}

/** G: CodeMirror 6 editor shared by read and edit modes. */
export default function CodeMirrorEditor({ value, language, readOnly = false, showLineNumbers = true, compact = false, onChange, onSave }: CodeMirrorEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  valueRef.current = value;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = "";
    const lang = languageSupport(language);
    const extensions = [
      lineNumbers(),
      highlightSpecialChars(),
      drawSelection(),
      highlightActiveLine(),
      history(),
      search({ top: true }),
      highlightSelectionMatches(),
      syntaxHighlighting(highlight),
      indentUnit.of("    "),
      EditorState.tabSize.of(4),
      EditorView.contentAttributes.of({ spellcheck: "false", "aria-label": "代码编辑区" }),
      keymap.of([
        { key: "Mod-s", run: () => { onSaveRef.current?.(false); return true; } },
        { key: "Shift-Mod-s", run: () => { onSaveRef.current?.(true); return true; } },
        { key: "Tab", run: insertTab },
        { key: "Shift-Tab", run: indentLess },
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
      }),
    ];
    if (!compact) extensions.push(bracketMatching(), indentOnInput());
    if (lang) extensions.push(lang);
    if (readOnly) extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false));
    if (!showLineNumbers) extensions.push(EditorView.theme({ ".cm-lineNumbers": { display: "none" } }));
    const view = new EditorView({
      state: EditorState.create({ doc: valueRef.current, extensions }),
      parent: host,
    });
    viewRef.current = view;
    let lastW = host.clientWidth;
    let lastH = host.clientHeight;
    let raf = requestAnimationFrame(() => {
      lastW = host.clientWidth;
      lastH = host.clientHeight;
      view.requestMeasure();
    });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const box = entries[0]?.contentRect;
        if (!box) return;
        if (!shouldRemeasureCodeMirror(lastW, lastH, box.width, box.height)) return;
        lastW = box.width;
        lastH = box.height;
        view.requestMeasure();
      });
      observer.observe(host);
    }
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      viewRef.current = null;
      view.destroy();
    };
  }, [language, readOnly, showLineNumbers, compact]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
    }
  }, [value]);

  return <div className={`m3-code-cm${readOnly ? " is-readonly" : ""}`} ref={hostRef} />;
}

