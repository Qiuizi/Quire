import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdapterRuntime } from "../../../viewers/adapter";
import { useAppearance, useTheme } from "../../../stores/appearanceStore";
import { useTabView } from "../../../stores/viewerStore";
import { canonicalPath } from "../../../lib/recent";
import { baseFileName } from "../../../services/exportNaming";
import { pdfMetaOf } from "../../../services/contract";
import EditConfirmBar from "../../../workbench/overlays/EditConfirmBar";
import PageOpsCard from "./PageOpsCard";
import { usePageOpsKeyboard } from "./usePageOpsKeyboard";
import {
  overwritePageOps,
  pageOpsModified,
  discardPageOps,
  reorderSelectedPages,
  savePageOpsAs,
  selectPage,
  usePageOps,
  type PageEntry,
} from "./pageOpsModel";

const PAD_X = 24;
const PAD_Y = 20;
const GAP = 24;
const LABEL_H = 26;

interface DragState {
  key: string;
  keys: string[];
  x: number;
  y: number;
  target: number;
  active: boolean;
}

export default function PageGridView({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const s = usePageOps(tabId);
  const view = useTabView(tabId);
  const appearance = useAppearance();
  const { resolved: theme } = useTheme();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [height, setHeight] = useState(600);
  const [scrollTop, setScrollTop] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pendingRef = useRef<{ key: string; x: number; y: number; pid: number } | null>(null);
  const suppressClickRef = useRef(false);
  const ptrRef = useRef({ x: 0, y: 0 });
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const invert = theme === "dark" && (appearance.invertByPath[canonicalPath(adapter.handle.path)] ?? false);
  const pdfInfo = pdfMetaOf(adapter.handle.meta);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setWidth(el.clientWidth); setHeight(el.clientHeight); });
    ro.observe(el);
    setWidth(el.clientWidth); setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) setScrollTop(el.scrollTop);
  };

  const entries = s.entries;
  const thumbW = s.thumbSize;
  const ratioOf = useCallback((e: PageEntry): number => {
    if (e.src === "orig" && pdfInfo && e.origPage != null) {
      const p = pdfInfo.pages[e.origPage];
      if (p && p.widthPt > 0 && p.heightPt > 0) {
        const r = p.heightPt / p.widthPt;
        return e.rotation % 180 === 0 ? r : 1 / r;
      }
    }
    return 841.89 / 595.28;
  }, [pdfInfo]);
  const maxRatio = useMemo(() => {
    let m = 841.89 / 595.28;
    for (const e of entries) m = Math.max(m, ratioOf(e));
    return Math.min(m, 1.72);
  }, [entries, ratioOf]);
  const frameHMax = Math.round(thumbW * maxRatio);
  const rowH = frameHMax + LABEL_H + 12;
  const cols = Math.max(1, Math.floor((width - PAD_X * 2 + GAP) / (thumbW + GAP)));
  const rows = Math.max(1, Math.ceil(entries.length / cols));
  const startRow = Math.max(0, Math.floor((scrollTop - height) / rowH));
  const endRow = Math.min(rows - 1, Math.ceil((scrollTop + height * 2) / rowH));
  const topPad = startRow * rowH;
  const bottomPad = Math.max(0, (rows - 1 - endRow) * rowH);
  const visible: number[] = [];
  for (let r = startRow; r <= endRow; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      if (idx < entries.length) visible.push(idx);
    }
  }

  const calcTarget = useCallback((clientX: number, clientY: number): number => {
    const el = scrollRef.current;
    if (!el) return entries.length;
    const rect = el.getBoundingClientRect();
    const localX = clientX - rect.left + el.scrollLeft - PAD_X;
    const localY = clientY - rect.top + el.scrollTop - PAD_Y;
    const colF = localX / (thumbW + GAP);
    const row = Math.floor(localY / rowH);
    if (row < 0) return 0;
    if (row >= rows) return entries.length;
    const col = Math.min(cols - 1, Math.max(0, Math.floor(colF)));
    const within = localX - col * (thumbW + GAP);
    const before = within < thumbW / 2;
    return Math.min(entries.length, Math.max(0, row * cols + col + (before ? 0 : 1)));
  }, [cols, entries.length, rowH, rows, thumbW]);

  /* Pointer drag: ghost card + insertion line + edge auto-scroll. */
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = pendingRef.current;
      if (!p || e.pointerId !== p.pid) return;
      ptrRef.current = { x: e.clientX, y: e.clientY };
      if (!dragRef.current) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
        const cur = s;
        if (!cur.selected.includes(p.key)) selectPage(tabId, p.key);
        const keys = cur.selected.includes(p.key) ? cur.selected : [p.key];
        const next: DragState = { key: p.key, keys, x: e.clientX, y: e.clientY, target: cur.entries.findIndex((x) => x.key === p.key), active: true };
        dragRef.current = next;
        setDrag(next);
        suppressClickRef.current = true;
      } else {
        const next = { ...dragRef.current, x: e.clientX, y: e.clientY, target: calcTarget(e.clientX, e.clientY) };
        dragRef.current = next;
        setDrag(next);
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = pendingRef.current;
      if (!p || e.pointerId !== p.pid) return;
      pendingRef.current = null;
      const d = dragRef.current;
      if (d?.active) {
        reorderSelectedPages(tabId, d.key, d.target);
        dragRef.current = null;
        setDrag(null);
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [calcTarget, s, tabId]);

  /* Edge auto-scroll + re-evaluate insertion while dragging. */
  useEffect(() => {
    if (!drag?.active) return;
    let raf = 0;
    const tick = () => {
      const el = scrollRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const { x, y } = ptrRef.current;
        let dy = 0;
        if (y < rect.top + 52) dy = -14;
        else if (y > rect.bottom - 52) dy = 14;
        if (dy) el.scrollTop += dy;
        const d = dragRef.current;
        if (d) {
          const target = calcTarget(x, y);
          if (target !== d.target) {
            dragRef.current = { ...d, x, y, target };
            setDrag({ ...d, x, y, target });
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [drag?.active, calcTarget]);

  const fileName = baseFileName(adapter.handle.path);
  const onGridKey = usePageOpsKeyboard({
    active: s.active, tabId, fileName, scrollRef, entries, cols, rowH,
    focusKey: s.focusKey, dragRef, pendingRef, setDrag, suppressClickRef,
  });

  if (!entries.length) return <div className="pageops-root"><div className="wb-drawer-empty">正在准备页面…</div></div>;

  const overwriteAllowed = !!s.perm?.overwriteAllowed && !s.perm?.signed && !s.perm?.encrypted;
  const overwriteReason = s.perm?.encrypted ? "加密 PDF 不可覆盖" : s.perm?.signed ? "带数字签名的 PDF 不可覆盖，请另存为新 PDF" : "当前 PDF 不可覆盖原件";

  return (
    <div className="pageops-root">
      {s.notice ? <div className="pageops-banner">{s.notice}</div> : null}
      {s.saveError ? <div className="pageops-banner is-error" role="alert">导出失败，原文件未修改：{s.saveError}</div> : null}
      <div
        className="pageops-grid-scroll"
        ref={scrollRef}
        tabIndex={0}
        role="listbox"
        aria-multiselectable="true"
        aria-label="页面管理网格"
        onScroll={onScroll}
        onKeyDown={onGridKey}
      >
        <div style={{ paddingTop: PAD_Y + topPad, paddingBottom: PAD_Y + bottomPad, paddingLeft: PAD_X, paddingRight: PAD_X }}>
          <div className="pageops-grid" style={{ gridTemplateColumns: `repeat(${cols}, ${thumbW}px)`, columnGap: GAP, rowGap: 12 }}>
            {visible.map((idx) => {
              const entry = entries[idx];
              const selected = s.selected.includes(entry.key);
              const focused = s.focusKey === entry.key;
              const frameH = Math.round(thumbW * ratioOf(entry));
              const dropBefore = !!drag?.active && drag.target === idx;
              const dropAfter = !!drag?.active && drag.target >= entries.length && idx === entries.length - 1;
              return (
                <PageOpsCard
                  key={entry.key}
                  adapter={adapter}
                  entry={entry}
                  idx={idx}
                  selected={selected}
                  focused={focused}
                  dropBefore={dropBefore}
                  dropAfter={dropAfter}
                  frameW={thumbW}
                  frameH={frameH}
                  frameHMax={frameHMax}
                  generation={view.generation}
                  dpr={dpr}
                  invert={invert}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    pendingRef.current = { key: entry.key, x: e.clientX, y: e.clientY, pid: e.pointerId };
                  }}
                  onClick={(e) => {
                    scrollRef.current?.focus({ preventScroll: true });
                    if (suppressClickRef.current) return;
                    selectPage(tabId, entry.key, {
                      additive: e.ctrlKey || e.metaKey,
                      range: e.shiftKey,
                    });
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      {drag?.active ? (
        <div className="pageops-ghost glass" style={{ left: drag.x + 14, top: drag.y + 14 }} aria-hidden="true">
          <span className="pageops-ghost-stack" />
          <span className="pageops-ghost-label">{drag.keys.length > 1 ? `移动 ${drag.keys.length} 页` : "移动页面"}</span>
        </div>
      ) : null}

      {pageOpsModified(tabId) ? (
        <EditConfirmBar
          countLabel={`已修改 ${s.index} 处`}
          saveLabel="另存为新 PDF"
          saveTitle="另存为新 PDF（原文件保持不变）"
          onSaveAs={() => savePageOpsAs(tabId, adapter)}
          onOverwrite={() => overwritePageOps(tabId, adapter)}
          overwriteAllowed={overwriteAllowed}
          overwriteDisabledReason={overwriteReason}
          overwriteTitle={`覆盖 “${fileName}”？`}
          overwriteDescription={`覆盖前会保留一份备份。${s.perm?.signed ? "此 PDF 带数字签名，覆盖会使其失效。" : "页面调整完成后将替换原文件。"}`}
          onDiscard={() => discardPageOps(tabId)}
          saving={s.saving}
        />
      ) : null}
    </div>
  );
}