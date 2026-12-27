import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type DocHandle, isTauri, type PdfTextItem } from "../platform";
import { PDF_PAD_Y, type PageDims } from "../lib/pdfMath";
import { RenderError, pdfRender } from "../pdf/pdfRender";
import { loadPdfPageText } from "../pdf/pdfTextCache";
import { extractPdfSelectionText } from "../pdf/pdfSelection";
import type { TextRect } from "../pdf/pdfText";
import PdfTextLayer from "./PdfTextLayer";

export interface PdfSearchHighlight {
  page: number;
  rect: TextRect;
}

type Props = {
  doc: DocHandle;
  scale: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  jumpSignal: { page: number; nonce: number; frac?: number } | null;
  /** 打开这份快照时恢复到的页：它渲染失败才算致命错误。 */
  initialPage: number;
  onPresented: () => void;
  onFatal: (message: string) => void;
  onZoomAt: (factor: number, clientX: number, clientY: number) => void;
  onJumpApplied?: () => void;
  active: boolean;
  /** 查找命中的高亮矩形（pt），未命中时为空数组。 */
  searchHits?: PdfSearchHighlight[];
  /** 当前激活命中，用于高亮贴合与居中跳转后的标记。 */
  activeHit?: PdfSearchHighlight | null;
};

const FALLBACK_DIMS: PageDims = { width: 612, height: 792 };

/**
 * 连续滚动的 PDF 页面栈（Q04 / Q09）。
 * 每页先用 pageSizes×scale 占好精确尺寸，进入可视区域附近才向渲染队列要位图；
 * 队列、缓存、过期任务与远页淘汰都在 `pdf/pdfRender.ts` 里。
 */
export default function PdfView({
  doc,
  scale,
  scrollRef,
  jumpSignal,
  initialPage,
  onPresented,
  onFatal,
  onZoomAt,
  onJumpApplied,
  active,
  searchHits = [],
  activeHit = null,
}: Props) {
  const pages = doc.info.pages ?? doc.pageSizes?.length ?? 0;
  const total = pages;

  // 打开这份快照后首次显示的是哪一页：它渲染失败才算致命错误（其余页失败只在页内提示）。
  const initialPageRef = useRef<number | null>(null);
  if (initialPageRef.current === null) initialPageRef.current = initialPage;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const onJumpAppliedRef = useRef(onJumpApplied);
  onJumpAppliedRef.current = onJumpApplied;

  // 跳页：等目标页宽高真正变成当前倍率对应尺寸后再滚动（不能靠固定延时），
  // 对齐页顶或按 pageFrac 居中；页内相对点由 Reader 在回调里按最终布局同步。
  useLayoutEffect(() => {
    if (!jumpSignal) return;
    const root = scrollRef.current;
    if (!root) return;
    const page = jumpSignal.page;
    const frac = jumpSignal.frac;
    let attempts = 0;
    let rafId = 0;
    let cancelled = false;
    const apply = () => {
      rafId = 0;
      if (cancelled) return;
      const el = root.querySelector<HTMLElement>(`.pdf-page[data-page="${page}"]`);
      const sheet = el?.querySelector<HTMLElement>(".pdf-sheet");
      if (!el || !sheet) {
        if (attempts < 24) {
          attempts += 1;
          rafId = requestAnimationFrame(apply);
        }
        return;
      }
      const dims = doc.pageSizes?.[page] ?? doc.pageSizes?.[0] ?? FALLBACK_DIMS;
      const s = scaleRef.current;
      const expectedW = Math.max(1, Math.round(dims.width * s));
      const expectedH = Math.max(1, Math.round(dims.height * s));
      const sr = sheet.getBoundingClientRect();
      const sizeReady = Math.abs(sr.width - expectedW) <= 1.5 && Math.abs(sr.height - expectedH) <= 1.5;
      if (!sizeReady && attempts < 24) {
        attempts += 1;
        rafId = requestAnimationFrame(apply);
        return;
      }
      const rr = root.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const top = root.scrollTop + (er.top - rr.top) - PDF_PAD_Y;
      if (frac != null) {
        const max = Math.max(0, root.scrollHeight - root.clientHeight);
        root.scrollTop = Math.min(max, Math.max(0, top + frac * sr.height - root.clientHeight / 2));
      } else {
        root.scrollTop = Math.max(0, top);
      }
      root.scrollLeft = 0;
      onJumpAppliedRef.current?.();
    };
    apply();
    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [jumpSignal, doc, scrollRef]);

  // Ctrl + 滚轮缩放（锚点在鼠标位置）；普通滚轮保持原生滚动
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      onZoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [scrollRef, onZoomAt]);

  if (pages === 0) {
    return <div className="state-card">这份 PDF 没有可显示的页面。</div>;
  }

  const onPdfCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = extractPdfSelectionText(e.currentTarget);
    if (!text) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
  };

  return (
    <div className="pdf-stack" onCopy={onPdfCopy}>
      {Array.from({ length: total }, (_, i) => (
        <PdfPage
          key={i}
          doc={doc}
          index={i}
          scale={scale}
          scrollRef={scrollRef}
          critical={i === initialPageRef.current}
          onPresented={onPresented}
          onFatal={onFatal}
          active={active}
          searchHits={searchHits.filter((h) => h.page === i).map((h) => h.rect)}
          activeRect={activeHit && activeHit.page === i ? activeHit.rect : null}
        />
      ))}
    </div>
  );
}

function PdfPage({
  doc,
  index,
  scale,
  scrollRef,
  critical,
  onPresented,
  onFatal,
  active,
  searchHits = [],
  activeRect = null,
}: {
  doc: DocHandle;
  index: number;
  scale: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  critical: boolean;
  onPresented: () => void;
  onFatal: (message: string) => void;
  active: boolean;
  searchHits?: TextRect[];
  activeRect?: TextRect | null;
}) {
  const dims = doc.pageSizes?.[index] ?? doc.pageSizes?.[0] ?? FALLBACK_DIMS;
  const w = Math.max(1, Math.round(dims.width * scale));
  const h = Math.max(1, Math.round(dims.height * scale));

  const holderRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(false);
  const presentedRef = useRef(false);
  const [nearView, setNearView] = useState(false);
  const [img, setImg] = useState<{ url: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [textItems, setTextItems] = useState<PdfTextItem[] | null>(null);
  const docId = doc.docId;

  // 文本层：只在这一页接近视口且标签激活时按需取字；失败降级为无文本层，不影响看页。
  useEffect(() => {
    if (!nearView || !active) return;
    let cancelled = false;
    loadPdfPageText(doc, index)
      .then((t) => {
        if (!cancelled) setTextItems(t?.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setTextItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [nearView, active, doc, index, docId]);

  // 每次渲染按当前 DPR / 倍率 / 页尺寸现算，不能用 useMemo 缓存：显示器 DPR 变化
  // （或自动化切换设备缩放）不会改变 scale/doc/index，缓存住旧 key 会让新位图永远被判成 stale。
  const targetKey = pdfRender.keyFor(doc.docId, index, scale, doc);

  // 可见性（提前约一页预取）；不可见时取消可见标记，允许缓存淘汰远页
  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const root = scrollRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target !== el) continue;
          const vis = entry.isIntersecting;
          visibleRef.current = vis;
          setNearView(vis);
          pdfRender.setVisible(doc, index, scale, vis && active);
        }
      },
      { root, rootMargin: "640px 0px", threshold: 0.01 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      pdfRender.setVisible(doc, index, scale, false);
    };
  }, [scrollRef, doc, index, scale, active]);

  // 按需渲染
  useEffect(() => {
    if (!nearView || !active) return;
    if (img && img.key === targetKey) return;
    if (!isTauri || doc.docId <= 0) {
      setError("browser");
      return;
    }
    let cancelled = false;
    let retryTimer = 0;
    setLoading(true);
    setError(null);
    const key = pdfRender.setVisible(doc, index, scale, true);
    const offEvict = pdfRender.onEvict(key, () => {
      if (!cancelled) setImg((cur) => (cur && cur.key === key ? null : cur));
    });
    pdfRender
      .requestPage(doc, index, scale)
      .then((res) => {
        if (cancelled) return;
        setImg({ url: res.url, key: res.key });
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof RenderError && e.code === "obsolete") {
          // 已经被更新的缩放请求取代：保持 loading，等新请求的结果；
          // 若目标 key 没变（被外部 invalidate 波及）则短延迟重试一次请求，避免永久卡在旧位图/占位。
          if (!cancelled) retryTimer = window.setTimeout(() => setRetryNonce((n) => n + 1), 40);
          return;
        }
        if (e instanceof RenderError && e.code === "browser") {
          setError("browser");
          setLoading(false);
          return;
        }
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        setLoading(false);
        if (critical) onFatal(msg);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      offEvict();
    };
  }, [nearView, active, scale, index, doc, targetKey, retryNonce, critical, onFatal]);

  const showImg = img && img.key === targetKey ? img : null;
  const showStale = img && img.key !== targetKey && !error;

  return (
    <div
      id={`pdf-page-${doc.docId}-${index}`}
      ref={holderRef}
      className="pdf-page"
      data-page={index}
      style={{ width: w }}
    >
      <div className="pdf-sheet" data-sheet-page={index} data-target-key={targetKey} data-img-key={img?.key ?? ""} style={{ width: w, height: h }}>
        {showImg ? (
          <img
            src={showImg.url}
            alt={`第 ${index + 1} 页`}
            draggable={false}
            width={w}
            height={h}
            onLoad={() => {
              if (!presentedRef.current) {
                presentedRef.current = true;
                onPresented();
              }
            }}
          />
        ) : null}

        {showStale ? (
          <img
            className="pdf-stale"
            src={img!.url}
            alt=""
            aria-hidden="true"
            draggable={false}
            width={w}
            height={h}
          />
        ) : null}

        {textItems && textItems.length > 0 ? (
          <PdfTextLayer
            items={textItems}
            scale={scale}
            highlights={searchHits}
            activeRect={activeRect}
            pageIndex={index}
          />
        ) : null}

        {!showImg && !showStale && !error ? (
          <div className="pdf-placeholder">
            <span className="spinner" />
            <span>第 {index + 1} 页</span>
          </div>
        ) : null}

        {error === "browser" ? (
          <div className="pdf-placeholder pdf-unsupported">
            <b>PDF 需要在 Windows 桌面版中查看</b>
            <span>浏览器预览不渲染 PDF；桌面版内置离线渲染引擎。</span>
          </div>
        ) : null}

        {error && error !== "browser" ? (
          <div className="pdf-error">
            <b>这一页没能显示</b>
            <span>{error}</span>
            <button
              className="btn btn-sm"
              type="button"
              onClick={() => {
                setError(null);
                setImg(null);
                setRetryNonce((n) => n + 1);
              }}
            >
              重试这一页
            </button>
          </div>
        ) : null}

        {loading && (showImg || showStale) ? <div className="pdf-updating">重新渲染…</div> : null}
      </div>
      <div className="pdf-page-no" aria-hidden="true">
        {index + 1}
      </div>
    </div>
  );
}