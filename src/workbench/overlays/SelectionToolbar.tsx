import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { AdapterRuntime, Annotation, HighlightColor, SelectionInfo, SelectionRect } from "../../viewers/adapter";
import { useWorkspace } from "../../stores/workspaceStore";
import { setLastHighlightColor, resolveDocKey, restoreDocAnnotation, toBackendInput, useLastHighlightColor } from "../../stores/annotationStore";
import { setSearch } from "../../stores/viewerStore";
import { toast } from "../../stores/notificationStore";
import { getDocxEdit } from "../../stores/docxEditStore";
import { isTauri } from "../../services/env";
import { beginSelectionEcho, commitSelectionEcho, selectionHostTab, useSelectionFocusEpoch } from "../../lib/selectionEcho";
import AnnotationNoteCard from "./AnnotationNoteCard";
import SelectionBarPopover from "./SelectionBarPopover";
import {
  anchorSpan,
  computeFloatPosition,
  copyText,
  findAnnotationAtPoint,
  getCanvasRect,
  isSelectionInVisibleCanvas,
} from "./selectionFloating";

type Mode =
  | { kind: "create"; sel: SelectionInfo }
  | { kind: "echo"; ann: Annotation; rect: SelectionRect }
  | null;

interface NoteState {
  initial: string;
  editing: boolean;
  rect: SelectionRect;
}

function anchorOfSelection(sel: SelectionInfo): SelectionRect {
  const first = sel.firstLineRect ?? { x: sel.rects[0]?.left ?? 0, y: sel.rects[0]?.top ?? 0, w: sel.rects[0]?.width ?? 0, h: sel.rects[0]?.height ?? 0 };
  const last = sel.lastLineRect ?? first;
  return anchorSpan(first, last);
}

export default function SelectionToolbar({ tabId }: { tabId: string | null }) {
  const ws = useWorkspace();
  const adapter: AdapterRuntime | null = ws.tabs.find((t) => t.id === tabId)?.adapter ?? null;
  const [mode, setMode] = useState<Mode>(null);
  const [note, setNote] = useState<NoteState | null>(null);
  const [flash, setFlash] = useState<"copy" | "note" | null>(null);
  const [busy, setBusy] = useState(false);
  const [barSize, setBarSize] = useState({ w: 0, h: 36 });
  const lastColor = useLastHighlightColor();
  const focusEpoch = useSelectionFocusEpoch();
  const barRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  const noteRef = useRef(note);
  const scrollBaseRef = useRef<{ top: number; left: number } | null>(null);
  const flashTimer = useRef(0);
  const keyTimer = useRef(0);
  modeRef.current = mode;
  noteRef.current = note;

  const hideAll = useCallback(() => {
    setMode(null);
    setNote(null);
    setFlash(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const showCreate = useCallback((sel: SelectionInfo) => {
    scrollBaseRef.current = null;
    setFlash(null);
    setNote(null);
    setMode({ kind: "create", sel });
  }, []);

  useEffect(() => {
    if (!adapter) return;
    const handlePointerDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest(".wb-sel-toolbar, .wb-note-card")) return;
      if (modeRef.current || noteRef.current) {
        setMode(null);
        setNote(null);
        setFlash(null);
      }
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const t = e.target as Element | null;
      if (t?.closest(".wb-sel-toolbar, .wb-note-card, .wb-command-palette, .wb-findbar")) return;
      const { clientX, clientY } = e;
      window.setTimeout(() => {
        void (async () => {
          const sel = window.getSelection();
          if (!tabId) return;
          if (sel && !sel.isCollapsed && sel.toString().trim()) {
            if (selectionHostTab(sel) !== tabId || !isSelectionInVisibleCanvas(sel, tabId)) return;
            const token = beginSelectionEcho(tabId, sel);
            const info = adapter.getSelection();
            if (commitSelectionEcho(tabId, token, window.getSelection(), selectionHostTab(window.getSelection()), info) && info) showCreate(info);
            return;
          }
          if (sel && sel.toString().trim()) return;
          const annId = findAnnotationAtPoint(clientX, clientY);
          if (!annId) return;
          try {
            const list = await adapter.annotations.list();
            const ann = list.find((a) => a.id === annId);
            if (!ann) return;
            const el = document.querySelector<HTMLElement>(`.canvas-host:not([hidden]) [data-ann-id="${CSS.escape(annId)}"]`);
            const r = el?.getBoundingClientRect();
            const rect: SelectionRect = r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : { x: clientX, y: clientY, w: 0, h: 0 };
            scrollBaseRef.current = null;
            setNote(null);
            setMode({ kind: "echo", ann, rect });
          } catch {
            /* ignore echo lookup failures */
          }
        })();
      }, 0);
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (!e.key.startsWith("Arrow") || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      window.clearTimeout(keyTimer.current);
      keyTimer.current = window.setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) {
          if (modeRef.current?.kind === "create") setMode(null);
          return;
        }
        if (!tabId || selectionHostTab(sel) !== tabId || !isSelectionInVisibleCanvas(sel, tabId)) return;
        const token = beginSelectionEcho(tabId, sel);
        const info = adapter.getSelection();
        if (commitSelectionEcho(tabId, token, window.getSelection(), selectionHostTab(window.getSelection()), info) && info) showCreate(info);
      }, 0);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (modeRef.current || noteRef.current)) {
        e.preventDefault();
        setMode(null);
        setNote(null);
        setFlash(null);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
        if (!tabId || selectionHostTab(sel) !== tabId) return;
        const token = beginSelectionEcho(tabId, sel);
        const info = adapter.getSelection();
        if (!info || !commitSelectionEcho(tabId, token, window.getSelection(), selectionHostTab(window.getSelection()), info)) return;
        e.preventDefault();
        showCreate(info);
        window.setTimeout(() => barRef.current?.querySelector<HTMLElement>("button")?.focus(), 0);
      }
    };
    const handleScroll = (e: Event) => {
      if (!modeRef.current && !noteRef.current) return;
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      if (!t.matches(".pdf-scroll, .flow-scroll, .office-host") && !t.closest(".pdf-scroll, .flow-scroll, .office-host")) return;
      if (!scrollBaseRef.current) {
        scrollBaseRef.current = { top: t.scrollTop, left: t.scrollLeft };
        return;
      }
      if (Math.abs(t.scrollTop - scrollBaseRef.current.top) > 24 || Math.abs(t.scrollLeft - scrollBaseRef.current.left) > 24) {
        setMode(null);
        setNote(null);
        setFlash(null);
      }
    };
    const handleClose = () => {
      setMode(null);
      setNote(null);
      setFlash(null);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointerup", handlePointerUp, true);
    document.addEventListener("keyup", handleKeyUp, true);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("scroll", handleScroll, true);
    window.addEventListener("quire:close-transient-overlays", handleClose);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointerup", handlePointerUp, true);
      document.removeEventListener("keyup", handleKeyUp, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("quire:close-transient-overlays", handleClose);
      window.clearTimeout(keyTimer.current);
      window.clearTimeout(flashTimer.current);
    };
  }, [adapter, showCreate, tabId]);

  /* Reset when switching tabs or focus pane (epoch guard). */
  useEffect(() => {
    setMode(null);
    setNote(null);
    setFlash(null);
  }, [tabId]);
  useEffect(() => {
    setMode(null);
    setNote(null);
    setFlash(null);
  }, [focusEpoch]);

  useLayoutEffect(() => {
    if (!mode || !barRef.current) return;
    const r = barRef.current.getBoundingClientRect();
    if (r.width > 0 && (Math.abs(r.width - barSize.w) > 0.5 || Math.abs(r.height - barSize.h) > 0.5)) {
      setBarSize({ w: r.width, h: r.height });
    }
  }, [mode, barSize.w, barSize.h]);

  if (!adapter || !mode) return null;

  const canvas = getCanvasRect(tabId);
  const anchor = mode.kind === "create" ? anchorOfSelection(mode.sel) : mode.rect;
  const estW = mode.kind === "create" ? 226 : 226;
  const width = barSize.w || estW;
  const pos = computeFloatPosition(anchor, width, barSize.h, canvas);
  const barStyle: CSSProperties = { left: pos.left, top: pos.top };

  const buildInput = (a: Annotation, patch?: Partial<Annotation>) => {
    const m = { ...a, ...patch };
    return toBackendInput(
      { kind: m.kind, color: m.color, quote: m.quote, anchor: m.anchor, note: m.note, quotePrefix: m.quotePrefix, quoteSuffix: m.quoteSuffix },
      a.id,
    );
  };

  const addHighlight = async (color: HighlightColor): Promise<Annotation | null> => {
    if (mode.kind !== "create") return null;
    setBusy(true);
    try {
      const sel = mode.sel;
      const created = await adapter.annotations.add({
        kind: "highlight",
        color,
        quote: sel.text,
        page: sel.page,
        anchor: sel.anchor,
        ...(sel.quotePrefix ? { quotePrefix: sel.quotePrefix } : {}),
        ...(sel.quoteSuffix ? { quoteSuffix: sel.quoteSuffix } : {}),
      });
      setLastHighlightColor(color);
      window.getSelection()?.removeAllRanges();
      setMode({ kind: "echo", ann: created, rect: anchor });
      return created;
    } catch {
      toast("无法保存高亮，请稍后重试");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const onColor = async (color: HighlightColor) => {
    if (busy) return;
    if (mode.kind === "create") {
      await addHighlight(color);
      return;
    }
    setBusy(true);
    try {
      const updated = await adapter.annotations.update(mode.ann.id, { color });
      setLastHighlightColor(color);
      setMode({ kind: "echo", ann: updated, rect: mode.rect });
    } catch {
      toast("无法更新颜色，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const onNote = async () => {
    if (busy) return;
    let ann: Annotation | null = mode.kind === "echo" ? mode.ann : null;
    let rect = anchor;
    if (mode.kind === "create") {
      ann = await addHighlight(lastColor);
      if (!ann) return;
    }
    if (!ann) return;
    setNote({ initial: ann.note ?? "", editing: true, rect });
  };

  const onCopy = async () => {
    const text = mode.kind === "create" ? mode.sel.text : mode.ann.quote;
    const ok = await copyText(text);
    if (!ok) {
      toast("复制失败");
      return;
    }
    setFlash("copy");
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => hideAll(), 800);
  };

  const onSearch = () => {
    if (mode.kind !== "create" || !tabId) return;
    const q = mode.sel.text.trim();
    setMode(null);
    setNote(null);
    window.getSelection()?.removeAllRanges();
    setSearch(tabId, { searchOpen: true, searchQuery: q });
  };

  const onStrikeout = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (mode.kind === "create") {
        const sel = mode.sel;
        const created = await adapter.annotations.add({
          kind: "strikeout",
          color: lastColor,
          quote: sel.text,
          page: sel.page,
          anchor: sel.anchor,
          ...(sel.quotePrefix ? { quotePrefix: sel.quotePrefix } : {}),
          ...(sel.quoteSuffix ? { quoteSuffix: sel.quoteSuffix } : {}),
        });
        window.getSelection()?.removeAllRanges();
        setMode({ kind: "echo", ann: created, rect: anchor });
      } else {
        const nextKind = mode.ann.kind === "strikeout" ? "highlight" : "strikeout";
        const updated = await adapter.annotations.update(mode.ann.id, { kind: nextKind });
        setMode({ kind: "echo", ann: updated, rect: mode.rect });
      }
    } catch {
      toast("无法更新删除线，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const onQuote = async () => {
    const src = mode.kind === "create"
      ? { quote: mode.sel.text, anchor: mode.sel.anchor, page: mode.sel.page }
      : { quote: mode.ann.quote, anchor: mode.ann.anchor, page: mode.ann.page };
    const anchor = src.anchor as { kind?: string; spineIndex?: number; href?: string } | null;
    const loc = adapter.location?.();
    const spineIndex = anchor?.kind === "epub" && typeof anchor.spineIndex === "number"
      ? anchor.spineIndex
      : adapter.kind === "epub" ? (loc?.page ?? null) : null;
    let chapter: string | null = null;
    if (spineIndex != null) {
      const book = (adapter as unknown as { book?: { spine?: Array<{ title?: string | null }> } }).book;
      chapter = book?.spine?.[spineIndex]?.title || `第 ${spineIndex + 1} 章`;
    }
    const page = src.page ?? (adapter.kind === "pdf" ? loc?.page ?? null : null);
    const docKey = isTauri
      ? await resolveDocKey(adapter.handle.docId, adapter.handle.rev).catch(() => adapter.handle.path)
      : adapter.handle.path;
    window.dispatchEvent(new CustomEvent("quire:quote-to-companion", {
      detail: {
        ...src,
        docId: adapter.handle.docId,
        rev: adapter.handle.rev,
        docKey,
        docPath: adapter.handle.path,
        docTitle: adapter.handle.path.split(/[\\/]/).pop() ?? adapter.handle.path,
        page,
        spineIndex,
        chapter,
      },
    }));
    hideAll();
  };

  const onDelete = async () => {
    if (mode.kind !== "echo" || busy) return;
    const deleted = mode.ann;
    setBusy(true);
    try {
      await adapter.annotations.remove(deleted.id);
      setMode(null);
      setNote(null);
      const docKey = isTauri ? await resolveDocKey(adapter.handle.docId, adapter.handle.rev).catch(() => null) : null;
      const label = deleted.kind === "note" ? "已删除批注" : "已删除高亮";
      toast(label, {
        actionLabel: isTauri && docKey ? "撤销" : undefined,
        durationMs: 6000,
        onAction: async () => {
          if (!docKey) return;
          try {
            if (adapter.restoreAnnotation) await adapter.restoreAnnotation(deleted.id);
            else await restoreDocAnnotation(docKey, deleted.id);
          } catch {
            toast("撤销失败");
          }
        },
      });
    } catch {
      toast("删除失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const saveNote = async (text: string) => {
    if (!note || mode.kind !== "echo") return;
    setBusy(true);
    try {
      const next = text.trim();
      const updated = await adapter.annotations.update(mode.ann.id, { note: next });
      setMode({ kind: "echo", ann: updated, rect: mode.rect });
      setNote(null);
      setFlash("note");
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlash(null), 800);
    } catch {
      toast("批注保存失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  let noteStyle: CSSProperties | undefined;
  if (note) {
    const NOTE_W = 288;
    const NOTE_H = 138;
    const c = canvas ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight } as DOMRect;
    const left = Math.min(Math.max(pos.left, c.left + 8), Math.max(c.left + 8, c.right - 8 - NOTE_W));
    let top = pos.placement === "above" ? pos.top - 8 - NOTE_H : pos.top + barSize.h + 8;
    if (pos.placement === "above" && top < c.top + 8) top = pos.top + barSize.h + 8;
    if (pos.placement === "below" && top + NOTE_H > c.bottom - 8) top = Math.max(c.top + 8, pos.top - 8 - NOTE_H);
    noteStyle = { position: "fixed", left, top, width: NOTE_W, zIndex: 35 };
  }

  return (
    <>
      <SelectionBarPopover
        mode={mode.kind}
        currentColor={mode.kind === "echo" ? (mode.ann.color as HighlightColor) : undefined}
        currentKind={mode.kind === "echo" ? mode.ann.kind : undefined}
        flash={flash}
        busy={busy}
        style={barStyle}
        barRef={barRef}
        onColor={(c) => void onColor(c)}
        onStrikeout={() => void onStrikeout()}
        onQuote={() => void onQuote()}
        onNote={() => void onNote()}
        onCopy={() => void onCopy()}
        onSearch={onSearch}
        onDelete={() => void onDelete()}
        onLink={adapter.kind === "docx" && getDocxEdit().active && mode.kind === "create" ? () => { window.dispatchEvent(new CustomEvent("quire:docx-link-open", { detail: { tabId } })); setMode(null); } : undefined}
      />
      {note ? (
        <AnnotationNoteCard
          initialNote={note.initial}
          title={note.editing ? "编辑批注" : "添加批注"}
          style={noteStyle}
          onSave={saveNote}
          onCancel={() => setNote(null)}
        />
      ) : null}
    </>
  );
}

// Keep the palette color type referenced for consumers importing SelectionToolbar module types.
export type { HighlightColor };

