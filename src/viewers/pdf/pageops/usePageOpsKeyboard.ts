import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import {
  deleteSelectedPages,
  redoPageOps,
  requestExitPageOps,
  selectAllPages,
  selectPage,
  togglePageFocus,
  undoPageOps,
  type PageEntry,
} from "./pageOpsModel";

const PAD_Y = 20;

interface KeyboardOpts {
  active: boolean;
  tabId: string;
  fileName: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  entries: PageEntry[];
  cols: number;
  rowH: number;
  focusKey: string | null;
  dragRef: { current: unknown | null };
  pendingRef: { current: unknown | null };
  setDrag: (v: null) => void;
  suppressClickRef: { current: boolean };
}

/** Window-level page-management shortcuts (Esc / undo / redo / select-all) + grid roving keys. */
export function usePageOpsKeyboard(o: KeyboardOpts): (e: ReactKeyboardEvent<HTMLDivElement>) => void {
  const { active, tabId, fileName, scrollRef, entries, cols, rowH, focusKey, dragRef, pendingRef, setDrag, suppressClickRef } = o;

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest("input, textarea, select, [contenteditable='true'], .m2-modal-backdrop, .wb-dialog, .wb-modal-backdrop")) return;
      if (e.isComposing) return;
      if (e.key === "Escape") {
        if (dragRef.current) {
          pendingRef.current = null; dragRef.current = null; setDrag(null); suppressClickRef.current = false;
        } else {
          e.preventDefault();
          void requestExitPageOps(tabId, fileName);
        }
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoPageOps(tabId); else undoPageOps(tabId);
        return;
      }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redoPageOps(tabId); return; }
      if (mod && e.key.toLowerCase() === "a") {
        const root = scrollRef.current;
        if (root && (root === document.activeElement || root.contains(document.activeElement) || document.activeElement === document.body)) {
          e.preventDefault();
          selectAllPages(tabId);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, tabId, fileName, scrollRef, dragRef, pendingRef, setDrag, suppressClickRef]);

  return (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || entries.length === 0) return;
    const cur = entries.findIndex((x) => x.key === focusKey);
    const idx = Math.max(0, cur);
    let next = idx;
    if (e.key === "ArrowLeft") next = Math.max(0, idx - 1);
    else if (e.key === "ArrowRight") next = Math.min(entries.length - 1, idx + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, idx - cols);
    else if (e.key === "ArrowDown") next = Math.min(entries.length - 1, idx + cols);
    else if (e.key === " ") {
      e.preventDefault();
      if (!focusKey) selectPage(tabId, entries[0].key);
      else togglePageFocus(tabId);
      return;
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      deleteSelectedPages(tabId);
      return;
    } else return;
    e.preventDefault();
    if (next === idx && focusKey) return;
    selectPage(tabId, entries[next].key);
    const el = scrollRef.current;
    if (el) {
      const row = Math.floor(next / cols);
      const top = PAD_Y + row * rowH;
      if (top < el.scrollTop + 10) el.scrollTop = Math.max(0, top - PAD_Y);
      else if (top + rowH > el.scrollTop + el.clientHeight - 10) el.scrollTop = top + rowH - el.clientHeight + PAD_Y;
    }
  };
}