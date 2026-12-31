import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AdapterRuntime } from "../adapter";
import type { OfficeXlsxViewer } from "./useOfficeDocument";
import type { XlsxCellM2 } from "../../services/contractM2";
import { baseFileName } from "../../services/exportNaming";
import { toast } from "../../stores/notificationStore";
import { getFocusedTabId } from "../../stores/splitStore";
import EditConfirmBar from "../../workbench/overlays/EditConfirmBar";
import {
  addressFromRowCol,
  cellInputText,
  getXlsxState,
  overwriteXlsx,
  saveXlsxAs,
  useXlsxModel,
  xlsxBeginEdit,
  xlsxCancelEdit,
  xlsxClearSelected,
  xlsxCommitEdit,
  xlsxCopySelected,
  xlsxDiscardChanges,
  xlsxInsertFormulaReference,
  xlsxMoveFormulaRef,
  xlsxMoveSelection,
  xlsxPasteToSelected,
  xlsxRedo,
  xlsxSelectCell,
  xlsxSetFormulaCaret,
  xlsxUndo,
  xlsxUpdateDraft,
} from "./xlsxEditModel";
import { FORMULA_REF_COLORS, colLetters, normalizeRange, parseFormulaRefs, type ArrowKey } from "./xlsxFormulaRefs";
import { modelOverlayEntries, overlayCellRect, overlaySheetIndex } from "./xlsxViewOverlayData";

interface Rect { x: number; y: number; w: number; h: number }
interface Geom {
  active: Rect | null;
  headW: number;
  headH: number;
  changed: Array<{ key: string; rect: Rect; cell: XlsxCellM2; address: string; dirty: boolean }>;
  refs: Array<{ key: string; rect: Rect; colorIndex: number }>;
  dragRect: Rect | null;
}

const EMPTY_GEOM: Geom = { active: null, headW: 50, headH: 22, changed: [], refs: [], dragRect: null };

function cellDisplay(cell: XlsxCellM2): string {
  if (cell.formula) return cell.display || `=${cell.formula}`;
  if (cell.display) return cell.display;
  return cellInputText(cell);
}

export default function XlsxCellSelection({
  tabId,
  adapter,
  viewer,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  viewer: OfficeXlsxViewer | null;
}) {
  const m = useXlsxModel(tabId);
  const rootRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const [geom, setGeom] = useState<Geom>(EMPTY_GEOM);
  const stateRef = useRef(m);
  stateRef.current = m;
  const dragPreviewRef = useRef<{ r1: number; c1: number; r2: number; c2: number } | null>(null);
  const dragRef = useRef<{ start: { row: number; col: number }; current: { row: number; col: number } } | null>(null);
  const active = m.editing && !!m.session;
  const hasModelLayer = !!m.session;

  /* Geometry follows scroll/zoom/resize; capped changed-cell overlays keep the frame cheap.
     In reading mode the same overlays still project the current edit model over the saved canvas. */
  useEffect(() => {
    if (!hasModelLayer || !viewer) { setGeom(EMPTY_GEOM); return; }
    let raf = 0;
    let last = "";
    const measure = () => {
      const root = rootRef.current;
      const canvas = viewer.canvasElement;
      if (!root || !canvas) { raf = requestAnimationFrame(measure); return; }
      const rRect = root.getBoundingClientRect();
      const cRect = canvas.getBoundingClientRect();
      const scale = viewer.getScale?.() || 1;
      const headW = 50 * scale;
      const headH = 22 * scale;
      const cur = stateRef.current;
      const editingNow = cur.editing && !!cur.session;
      const rectOf = (addr: string): Rect | null => {
        const r = viewer.getCellViewportRect?.(addr);
        if (!r) return null;
        const shifted = overlayCellRect(r, cRect, rRect);
        return shifted ? { x: shifted.x, y: shifted.y, w: shifted.width, h: shifted.height } : null;
      };
      const activeRect = editingNow ? rectOf(cur.activeCell) : null;
      const changed: Geom["changed"] = [];
      let n = 0;
      const modelSheet = editingNow ? cur.activeSheet : overlaySheetIndex(viewer, cur.activeSheet);
      const entries = modelOverlayEntries(
        cur.overrideCells,
        cur.changedCells,
        modelSheet,
        editingNow && cur.editingCell ? cur.activeCell : null,
      );
      for (const entry of entries) {
        if (n >= 400) break;
        const rect = rectOf(entry.address);
        if (!rect) continue;
        if (rect.x + rect.w <= headW || rect.y + rect.h <= headH || rect.x > cRect.width || rect.y > cRect.height) continue;
        changed.push({ key: entry.key, rect, cell: entry.cell, address: entry.address, dirty: entry.dirty });
        n += 1;
      }
      const refs: Geom["refs"] = [];
      if (editingNow && cur.editingCell && cur.draft.startsWith("=")) {
        const spans = parseFormulaRefs(cur.draft.slice(1));
        spans.forEach((span, idx) => {
          const a = rectOf(`${colLetters(span.range.c1)}${span.range.r1}`);
          const b = rectOf(`${colLetters(span.range.c2)}${span.range.r2}`);
          if (!a || !b) return;
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          const w = Math.max(a.x + a.w, b.x + b.w) - x;
          const h = Math.max(a.y + a.h, b.y + b.h) - y;
          refs.push({ key: `${span.start}-${span.end}`, rect: { x, y, w, h }, colorIndex: idx % FORMULA_REF_COLORS.length });
        });
      }
      let dragRect: Rect | null = null;
      const dp = dragPreviewRef.current;
      if (editingNow && dp) {
        const a = rectOf(`${colLetters(dp.c1)}${dp.r1}`);
        const b = rectOf(`${colLetters(dp.c2)}${dp.r2}`);
        if (a && b) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          dragRect = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
        }
      }
      const next: Geom = { active: activeRect, headW, headH, changed, refs, dragRect };
      const sig = JSON.stringify(next);
      if (sig !== last) { last = sig; setGeom(next); }
      raf = requestAnimationFrame(measure);
    };
    raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [hasModelLayer, m.editing, m.session?.sessionId, viewer]);

  useEffect(() => {
    if (!active || !m.editingCell || m.editFocus !== "cell") return;
    const el = cellInputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const len = el.value.length;
    try { el.setSelectionRange(len, len); } catch { /* ignore */ }
  }, [active, m.editingCell, m.editFocus, m.activeCell]);

  const dragCleanupRef = useRef<(() => void) | null>(null);
  /* Pointer + keyboard capture inside this document pane only (no interference with toolbars/modals). */
  useEffect(() => {
    if (!active || !viewer) return;
    const inRoot = (x: number, y: number): boolean => {
      const root = rootRef.current;
      if (!root) return false;
      const r = root.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const modalOpen = (): boolean => !!document.querySelector(".m2-modal-backdrop, .wb-dialog, .wb-modal-backdrop");
    const startRefDrag = (e: PointerEvent, hit: { row: number; col: number }) => {
      dragCleanupRef.current?.();
      dragRef.current = { start: { row: hit.row, col: hit.col }, current: { row: hit.row, col: hit.col } };
      dragPreviewRef.current = { r1: hit.row, c1: hit.col, r2: hit.row, c2: hit.col };
      const onMove = (ev: PointerEvent) => {
        const curDrag = dragRef.current;
        if (!curDrag) return;
        const h = viewer.getCellAt?.(ev.clientX, ev.clientY);
        if (!h) return;
        curDrag.current = { row: h.row, col: h.col };
        const range = normalizeRange(curDrag.start, curDrag.current);
        dragPreviewRef.current = range;
      };
      const finish = (commit: boolean) => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
        const curDrag = dragRef.current;
        dragRef.current = null;
        dragPreviewRef.current = null;
        if (commit && curDrag) {
          const range = normalizeRange(curDrag.start, curDrag.current);
          xlsxInsertFormulaReference(tabId, range);
        }
        requestAnimationFrame(() => {
          if (stateRef.current.editFocus === "cell") cellInputRef.current?.focus({ preventScroll: true });
        });
      };
      const onUp = (ev: PointerEvent) => {
        const curDrag = dragRef.current;
        if (curDrag) {
          const h = viewer.getCellAt?.(ev.clientX, ev.clientY);
          if (h) curDrag.current = { row: h.row, col: h.col };
        }
        finish(true);
      };
      const onCancel = () => finish(false);
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onCancel, true);
      dragCleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onCancel, true);
      };
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || modalOpen() || !inRoot(e.clientX, e.clientY)) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest(".xlsx-cell-input, .m2-confirm-bar, .m2-modal-backdrop, .xlsx-conflict-banner, .xlsx-filter-mask, .xlsx-filter-btn, .xlsx-filter-popover")) return;
      const cur = stateRef.current;
      if (cur.editingCell && cur.draft.startsWith("=")) {
        const hit = viewer.getCellAt?.(e.clientX, e.clientY);
        if (hit) {
          e.preventDefault();
          e.stopPropagation();
          startRefDrag(e, hit);
          return;
        }
      }
      e.stopPropagation();
      if (cur.editingCell) void xlsxCommitEdit(tabId);
      const hit = viewer.getCellAt?.(e.clientX, e.clientY);
      if (hit) {
        xlsxSelectCell(tabId, cur.activeSheet, addressFromRowCol(hit.row, hit.col));
      }
      rootRef.current?.focus({ preventScroll: true });
    };
    const onDblClick = (e: MouseEvent) => {
      if (modalOpen() || !inRoot(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = stateRef.current;
      const hit = viewer.getCellAt?.(e.clientX, e.clientY);
      if (!hit) return;
      const address = addressFromRowCol(hit.row, hit.col);
      if (address !== cur.activeCell) { xlsxSelectCell(tabId, cur.activeSheet, address); return; }
      xlsxBeginEdit(tabId, undefined, "cell");
    };
    const onKey = (e: KeyboardEvent) => {
      if (getFocusedTabId() !== tabId) return;
      const cur = stateRef.current;
      if (modalOpen() || !cur.editing || !cur.session || e.isComposing) return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae && ae !== rootRef.current && ae.closest("input, textarea, select, button, a, [contenteditable='true'], [role='button']")) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (cur.editingCell) return;
      if (mod) {
        if (k === "z") { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) void xlsxRedo(tabId); else void xlsxUndo(tabId); return; }
        if (k === "y") { e.preventDefault(); e.stopPropagation(); void xlsxRedo(tabId); return; }
        if (k === "c") { e.preventDefault(); e.stopPropagation(); void xlsxCopySelected(tabId); return; }
        if (k === "v") { e.preventDefault(); e.stopPropagation(); void xlsxPasteToSelected(tabId); return; }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        xlsxBeginEdit(tabId, undefined, "cell");
      } else if (e.key === "F2") {
        e.preventDefault(); e.stopPropagation();
        xlsxBeginEdit(tabId, undefined, "cell");
      } else if (e.key === "Tab") {
        e.preventDefault(); e.stopPropagation();
        xlsxMoveSelection(tabId, e.shiftKey ? "left" : "right");
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault(); e.stopPropagation();
        xlsxMoveSelection(tabId, e.key === "ArrowDown" ? "down" : e.key === "ArrowUp" ? "up" : e.key === "ArrowLeft" ? "left" : "right");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault(); e.stopPropagation();
        void xlsxClearSelected(tabId);
      } else if (e.key.length === 1) {
        if (cur.readOnly) { toast(cur.readOnlyReason || "此工作簿已设为只读锁定"); return; }
        e.preventDefault(); e.stopPropagation();
        xlsxBeginEdit(tabId, e.key, "cell");
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("dblclick", onDblClick, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      dragRef.current = null;
      dragPreviewRef.current = null;
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("dblclick", onDblClick, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [active, viewer, tabId]);

  /* Keep the caret synced when formula actions (ref insert / arrow move) rewrite the draft. */
  useEffect(() => {
    if (!active || !m.editingCell || m.editFocus !== "cell") return;
    const el = cellInputRef.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    const pos = Math.max(0, Math.min(m.formulaCaret, el.value.length));
    try {
      if (el.selectionStart !== pos || el.selectionEnd !== pos) el.setSelectionRange(pos, pos);
    } catch { /* ignore */ }
  }, [active, m.editingCell, m.editFocus, m.draft, m.formulaCaret]);

  const fileName = useMemo(() => baseFileName(adapter.handle.path), [adapter.handle.path]);
  if (!hasModelLayer) return null;

  const a = geom.active;
  const formulaEditing = m.editingCell && m.draft.startsWith("=");
  const editingStyle: CSSProperties | undefined = a && m.editingCell ? {
    left: a.x, top: a.y,
    width: Math.max(a.w, 48, formulaEditing ? Math.min(620, Math.max(140, m.draft.length * 8 + 30)) : 48),
    height: Math.max(a.h, 18),
  } : undefined;
  const align = m.cell?.style?.horizontalAlign ?? "left";
  const readOnlyBanner = m.readOnly ? (m.readOnlyReason || "此工作簿已设为只读锁定") : null;

  const onCellKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      if (getFocusedTabId() !== tabId) return;
      e.preventDefault();
      void (async () => {
        await xlsxCommitEdit(tabId);
        await saveXlsxAs(tabId, adapter);
      })();
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const arrowKeys: ArrowKey[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if ((arrowKeys as string[]).includes(e.key) && m.draft.startsWith("=")) {
      const caret = e.currentTarget.selectionStart ?? m.draft.length;
      xlsxSetFormulaCaret(tabId, caret);
      if (xlsxMoveFormulaRef(tabId, e.key as ArrowKey, caret)) {
        e.preventDefault();
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      void xlsxCommitEdit(tabId, e.shiftKey ? "up" : "down");
      rootRef.current?.focus({ preventScroll: true });
    } else if (e.key === "Tab") {
      e.preventDefault();
      void xlsxCommitEdit(tabId, e.shiftKey ? "left" : "right");
      rootRef.current?.focus({ preventScroll: true });
    } else if (e.key === "Escape") {
      e.preventDefault();
      xlsxCancelEdit(tabId);
      rootRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <div className="xlsx-edit-overlay" ref={rootRef} tabIndex={-1}>
      {readOnlyBanner ? <div className="xlsx-conflict-banner" role="status">{readOnlyBanner}</div> : null}
      {!readOnlyBanner && m.conflictDiskFingerprint ? (
        <div className="xlsx-conflict-banner is-conflict" role="alert">
          <span>原文件已在外部修改，覆盖原件已阻止。</span>
          <button type="button" className="m2-btn primary" onClick={() => { void (async () => { if (getXlsxState(tabId).editingCell) await xlsxCommitEdit(tabId); await saveXlsxAs(tabId, adapter); })(); }}>另存为新表格</button>
        </div>
      ) : null}
      {a ? (
        <>
          <div className="xlsx-cell-hdr-col" style={{ left: a.x, top: 0, width: a.w, height: Math.max(0, a.y) }} />
          <div className="xlsx-cell-hdr-row" style={{ left: 0, top: a.y, width: Math.max(0, a.x), height: a.h }} />
          <div className={`xlsx-cell-box${m.editingCell ? " is-editing" : ""}`} style={{ left: a.x, top: a.y, width: a.w, height: a.h }} />
        </>
      ) : null}
      {geom.changed.map(({ key, rect, cell, dirty }) => {
        const isError = cell.valueType === "error";
        const isUnsupported = Boolean(cell.unsupported) || cell.recalcState === "unsupported";
        return (
          <div
            key={key}
            className="xlsx-cell-changed"
            title={isError ? `公式错误：${cell.display || String(cell.value ?? "错误")}` : isUnsupported ? `不支持的函数：${cell.display || cell.formula || ""}` : undefined}
            style={{
              left: rect.x, top: rect.y, width: rect.w, height: rect.h,
              textAlign: (cell.style?.horizontalAlign as CSSProperties["textAlign"]) ?? "left",
              background: cell.style?.fillColor ?? "#ffffff",
              color: isError ? "#dc2626" : cell.style?.fontColor ?? "#111827",
              fontWeight: cell.style?.bold || isError ? 600 : 400,
              fontStyle: cell.style?.italic ? "italic" : "normal",
            }}
          >
            <span>{cellDisplay(cell)}</span>
            {dirty ? <i className="xlsx-cell-triangle" aria-hidden="true" /> : null}
            {isError ? <span className="xlsx-cell-badge is-error" title="公式错误">!</span> : null}
            {!isError && isUnsupported ? <span className="xlsx-cell-badge is-unsupported" title="不支持的函数">?</span> : null}
          </div>
        );
      })}
      {geom.refs.map(({ key, rect, colorIndex }) => {
        const color = FORMULA_REF_COLORS[colorIndex] ?? FORMULA_REF_COLORS[0];
        return (
          <div
            key={`ref-${key}`}
            className="xlsx-ref-outline"
            aria-hidden="true"
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, borderColor: color, background: `${color}14` }}
          />
        );
      })}
      {geom.dragRect ? (
        <div
          className="xlsx-ref-outline is-dragging"
          aria-hidden="true"
          style={{ left: geom.dragRect.x, top: geom.dragRect.y, width: geom.dragRect.w, height: geom.dragRect.h, borderColor: "#2563EB", background: "rgba(37,99,235,0.12)" }}
        />
      ) : null}
      {a && m.editingCell ? (
        <input
          ref={cellInputRef}
          className="xlsx-cell-input"
          style={{
            ...editingStyle,
            textAlign: align as CSSProperties["textAlign"],
            background: m.cell?.style?.fillColor ?? "#ffffff",
            color: m.cell?.style?.fontColor ?? "#111827",
          }}
          value={m.draft}
          spellCheck={false}
          aria-label={`编辑单元格 ${m.activeCell}`}
          onChange={(e) => xlsxUpdateDraft(tabId, e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onSelect={(e) => xlsxSetFormulaCaret(tabId, e.currentTarget.selectionStart ?? 0)}
          onKeyUp={(e) => {
            if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
              xlsxSetFormulaCaret(tabId, e.currentTarget.selectionStart ?? 0);
            }
          }}
          onKeyDown={onCellKey}
          onBlur={() => { /* keep draft until explicit commit/cancel/select */ }}
        />
      ) : null}
      {m.editing && m.dirty ? (
        <EditConfirmBar
          countLabel={`已修改 ${m.changedCount} 个单元格`}
          saveLabel="另存为新表格"
          saveTitle="另存为新表格（Ctrl+S，原文件保持不变）"
          onSaveAs={async () => { if (getXlsxState(tabId).editingCell) await xlsxCommitEdit(tabId); return saveXlsxAs(tabId, adapter); }}
          onOverwrite={() => overwriteXlsx(tabId, adapter)}
          overwriteAllowed={!m.readOnly && m.overwriteRecommended && m.warnings.length === 0}
          overwriteDisabledReason="此工作簿包含复杂元素（宏/透视表/图表/嵌入对象）或为只读，严禁覆盖原件"
          overwriteTitle={`覆盖 “${fileName}”？`}
          overwriteDescription="覆盖前会保留一份备份。"
          onDiscard={() => { xlsxCancelEdit(tabId); return xlsxDiscardChanges(tabId, adapter); }}
          saving={m.saving}
        />
      ) : null}
    </div>
  );
}
