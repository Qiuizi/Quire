import { useEffect, useReducer, useRef, useState, type KeyboardEvent, type WheelEvent } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import type { PdfAdapter } from "./PdfAdapter";
import type { Annotation } from "../adapter";
import PdfPage from "./PdfPage";
import { useElementSize, useDevicePixelRatio, useDebouncedValue } from "./usePdfViewport";
import {
  clampPage, currentPageFromScroll, pageCssSize, requestScale, round2, windowAround,
} from "./pageWindow";
import { getTab, patchTab, requestJump, setPage, useTabView } from "../../stores/viewerStore";
import { canonicalPath } from "../../lib/recent";
import { getProgress, saveProgress } from "../../lib/progress";
import { useAppearance, useTheme } from "../../stores/appearanceStore";
import { updateRecentPositionEntry } from "../../stores/recentStore";

const PAD_TOP = 22;
const PAD_X = 28;
const PAD_BOTTOM = 32;
const GAP = 14;
const SAVE_DELAY = 350;

function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.min(4, Math.max(0.25, round2(z)));
}

export default function PdfViewer({ tabId }: { tabId: string }) {
  const adapter = useCurrentAdapter() as PdfAdapter;
  const view = useTabView(tabId);
  const { resolved: theme } = useTheme();
  const appearance = useAppearance();
  const dpr = useDevicePixelRatio();
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [scrollRef, viewport] = useElementSize<HTMLDivElement>();
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const saveTimer = useRef<number | null>(null);
  const rafRef = useRef(0);
  const restoredRef = useRef(false);
  const skipInvalidateRef = useRef(true);
  const version = adapter.getVersion();

  useEffect(() => {
    const off = adapter.subscribe(force);
    return () => {
      off();
    };
  }, [adapter]);

  useEffect(() => {
    let cancelled = false;
    adapter.annotations
      .list()
      .then((list) => {
        if (!cancelled) setAnnotations(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [adapter, version]);

  const pages = adapter.pages();
  const count = Math.max(0, adapter.pageCount());
  const rotation = view.rotation;
  const currentPage = clampPage(view.page ?? 0, Math.max(1, count));

  /* Fit-width / fit-page zoom derived from viewport & page sizes. */
  let fittedZoom = view.zoom;
  if (count > 0 && viewport.width > 0) {
    const availW = Math.max(80, viewport.width - PAD_X * 2);
    if (view.fit === "fit-page") {
      const dims = pageCssSize(pages[Math.min(currentPage, pages.length - 1)], 1, rotation);
      const availH = Math.max(80, viewport.height - PAD_TOP - 40);
      fittedZoom = clampZoom(Math.min(availW / dims.width, availH / dims.height));
    } else if (view.fit === "fit-width") {
      const maxW = Math.max(...pages.map((p) => pageCssSize(p, 1, rotation).width));
      fittedZoom = clampZoom(availW / maxW);
    }
  }
  const zoom = view.fit === "custom" ? view.zoom : fittedZoom;

  useEffect(() => {
    if (view.fit !== "custom" && Math.abs(view.zoom - zoom) > 0.001) {
      patchTab(tabId, { zoom });
    }
  }, [view.fit, view.zoom, zoom, tabId]);

  const bitmapZoom = useDebouncedValue(zoom, 120);
  const bitmapScale = requestScale(bitmapZoom, dpr);

  useEffect(() => {
    if (skipInvalidateRef.current) {
      skipInvalidateRef.current = false;
      return;
    }
    adapter.invalidateViewport(false);
  }, [adapter, bitmapScale, rotation, dpr, view.viewMode]);

  /* Restore progress once after opening. */
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const rec = getProgress(adapter.handle.path);
    if (!rec) return;
    if (typeof rec.scale === "number" && rec.fit === "custom") patchTab(tabId, { zoom: rec.scale, fit: "custom" });
    else if (rec.fit === "page") patchTab(tabId, { fit: "fit-page" });
    else if (rec.fit === "width") patchTab(tabId, { fit: "fit-width" });
    const p = clampPage(typeof rec.page === "number" ? rec.page : 0, Math.max(1, count));
    if (count > 0) requestJump(tabId, p);
  }, [adapter, count, tabId]);

  /* Page geometry & scroll offsets. */
  const sizes = pages.slice(0, count).map((p) => pageCssSize(p, zoom, rotation));
  const heights = sizes.map((s) => s.height + GAP);
  const offsets: number[] = [];
  let acc = PAD_TOP;
  for (let i = 0; i < heights.length; i++) {
    offsets.push(acc);
    acc += heights[i];
  }

  const scrollToPage = (el: HTMLDivElement, p: number, behavior: ScrollBehavior = "auto") => {
    const top = offsets[clampPage(p, Math.max(1, count))];
    if (top !== undefined) el.scrollTo({ top: Math.max(0, top - 8), behavior });
  };

  /* Jump requests (toolbar, outline, thumbnails, search). */
  useEffect(() => {
    if (view.viewMode !== "continuous") return;
    const el = scrollRef.current;
    if (!el || count === 0) return;
    scrollToPage(el, view.jumpPage ?? view.page ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.jumpNonce, view.viewMode]);

  /* Keep current page anchored when zoom/rotation/layout mode changes. */
  useEffect(() => {
    if (view.viewMode !== "continuous") return;
    const el = scrollRef.current;
    if (!el || count === 0) return;
    scrollToPage(el, getTab(tabId).page ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, rotation, view.viewMode]);

  const handleScroll = () => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollRef.current;
      if (!el || count === 0) return;
      const p = currentPageFromScroll(offsets, heights, el.scrollTop, el.clientHeight);
      if (getTab(tabId).page !== p) setPage(tabId, p);
      if (!restoredRef.current) return;
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        saveProgress(adapter.handle.path, {
          page: p,
          pageFrac: 0,
          scale: zoom,
          fit: view.fit === "fit-width" ? "width" : view.fit === "fit-page" ? "page" : "custom",
          at: Date.now(),
        });
        updateRecentPositionEntry(adapter.handle.path, `第 ${p + 1} / ${count} 页`);
      }, SAVE_DELAY);
    });
  };

  /* Scroll to active search hit page/overlay. */
  useEffect(() => {
    if (!view.searchOpen || view.searchHits.length === 0) return;
    const hit = view.searchHits[view.searchIndex];
    if (!hit) return;
    if (hit.page != null && hit.page !== getTab(tabId).page) adapter.goToPage(hit.page);
    const timer = window.setTimeout(() => {
      scrollRef.current
        ?.querySelector<HTMLElement>(".pdf-search-hit.current")
        ?.scrollIntoView({ block: "center", inline: "nearest" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [adapter, view.searchIndex, view.searchHits, view.searchOpen, tabId]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    };
  }, []);

  const invert =
    theme === "dark" && (appearance.invertByPath[canonicalPath(adapter.handle.path)] ?? false);

  if (adapter.isPreview) {
    const dims = pageCssSize(pages[0], Math.min(zoom, 1.2), rotation);
    return (
      <div className="pdf-scroll pdf-preview-scroll">
        <div className="pdf-preview-page" style={{ width: `${dims.width}px`, height: `${dims.height}px` }}>
          <div className="pdf-preview-badge">浏览器预览</div>
          <div className="pdf-preview-title">PDF 页面由纯 Rust 引擎经 quire-asset 协议提供</div>
          <p>浏览器预览不渲染 PDF 位图与文本层，请在桌面应用中打开以查看真实页面。</p>
        </div>
      </div>
    );
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const cur = getTab(tabId).page ?? 0;
    if (e.key === "ArrowRight" || e.key === "PageDown") {
      e.preventDefault();
      adapter.goToPage(cur + 1);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      adapter.goToPage(cur - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      adapter.goToPage(0);
    } else if (e.key === "End") {
      e.preventDefault();
      adapter.goToPage(count - 1);
    }
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    adapter.setZoom(zoom * (e.deltaY < 0 ? 1.1 : 0.9));
  };

  if (count === 0) {
    return <div className="pdf-empty">此文档没有可显示的页面</div>;
  }

  if (view.viewMode === "single" || view.viewMode === "double") {
    const p = clampPage(view.page ?? 0, count);
    const list =
      view.viewMode === "single"
        ? [p]
        : [p - (p % 2), p - (p % 2) + 1].filter((x) => x >= 0 && x < count);
    return (
      <div className="pdf-scroll pdf-paged" ref={scrollRef} onKeyDown={onKeyDown} tabIndex={0}>
        <div className="pdf-spread">
          {list.map((idx) => (
            <PdfPage
              key={`${adapter.handle.docId}:${idx}`}
              adapter={adapter}
              page={idx}
              zoom={zoom}
              rotation={rotation}
              bitmapScale={bitmapScale}
              generation={view.generation}
              visible={idx === p}
              invert={invert}
              annotations={annotations}
            />
          ))}
        </div>
      </div>
    );
  }

  const dom = windowAround(currentPage, count, 2);
  return (
    <div className="pdf-scroll" ref={scrollRef} onScroll={handleScroll} onKeyDown={onKeyDown} onWheel={onWheel} tabIndex={0}>
      <div className="pdf-stack" style={{ padding: `${PAD_TOP}px ${PAD_X}px ${PAD_BOTTOM}px` }}>
        {Array.from({ length: count }, (_, i) => (
          <div
            key={`${adapter.handle.docId}:${i}`}
            className="pdf-page-slot"
            data-page-slot={i}
            style={{ height: `${heights[i]}px` }}
          >
            {i >= dom.start && i <= dom.end ? (
              <PdfPage
                adapter={adapter}
                page={i}
                zoom={zoom}
                rotation={rotation}
                bitmapScale={bitmapScale}
                generation={view.generation}
                visible={i === currentPage}
                invert={invert}
                annotations={annotations}
              />
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}