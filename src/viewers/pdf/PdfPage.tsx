import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { AppErrorPayload, PageTextLayer } from "../../services/contract";
import { makeError, toAppError } from "../../services/errors";
import { IconAlert } from "../../components/icons";
import type { Annotation } from "../adapter";
import { getTab, patchTab, useTabView } from "../../stores/viewerStore";
import { useAnnotationPulse } from "../../stores/annotationStore";
import type { PdfAnchor } from "../../services/contractM2";
import type { PdfAdapter } from "./PdfAdapter";
import PdfTextLayer, { PdfCopyPageButton } from "./PdfTextLayer";
import { hitsOnPage } from "./pdfSearch";
import { PT_TO_CSS, pageCssSize } from "./pageWindow";

interface Props {
  adapter: PdfAdapter;
  page: number;
  zoom: number;
  rotation: 0 | 90 | 180 | 270;
  bitmapScale: number;
  generation: number;
  visible: boolean;
  invert: boolean;
  annotations: Annotation[];
}

type BitmapState = "loading" | "ready" | "error";

export default function PdfPage({
  adapter,
  page,
  zoom,
  rotation,
  bitmapScale,
  generation,
  visible,
  invert,
  annotations,
}: Props) {
  const tabId = adapter.handle.tabId;
  const view = useTabView(tabId);
  const pulse = useAnnotationPulse();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<BitmapState>("loading");
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [layer, setLayer] = useState<PageTextLayer | null>(null);
  const autoRetryRef = useRef(0);
  const recoveringRef = useRef(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const size = adapter.pageSize(page);
  const dims = pageCssSize(size, zoom, rotation);
  const cssScale = zoom * PT_TO_CSS;
  const baseW = size.widthPt * PT_TO_CSS * zoom;
  const baseH = size.heightPt * PT_TO_CSS * zoom;
  const tx = rotation === 90 ? baseH : rotation === 180 ? baseW : rotation === 270 ? 0 : 0;
  const ty = rotation === 90 ? 0 : rotation === 180 ? baseH : rotation === 270 ? baseW : 0;
  const rotorStyle: CSSProperties = rotation
    ? {
        width: `${baseW}px`,
        height: `${baseH}px`,
        transform: `translate(${tx}px, ${ty}px) rotate(${rotation}deg)`,
        transformOrigin: "0 0",
      }
    : { width: `${baseW}px`, height: `${baseH}px` };

  /* Bitmap load + generation guard + page-level recovery. */
  useEffect(() => {
    if (adapter.isPreview) return;
    let cancelled = false;
    let retryTimer = 0;
    const ctrl = new AbortController();
    const scheduleRetry = (delayMs: number) => {
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => {
        if (!cancelled && !ctrl.signal.aborted) setRetryTick((n) => n + 1);
      }, delayMs);
    };
    setState((prev) => (prev === "error" ? "loading" : prev));
    adapter
      .loadPageBitmap(page, bitmapScale, rotation, generation, visibleRef.current, ctrl.signal)
      .then((res) => {
        if (cancelled || ctrl.signal.aborted) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
          if (canvas.width !== res.width || canvas.height !== res.height) {
            canvas.width = res.width;
            canvas.height = res.height;
          }
          const ctx = canvas.getContext("2d");
          if (ctx) ctx.drawImage(res.image, 0, 0);
        } catch {
          throw makeError("IO_ERROR", "页面位图绘制失败，请点击重试");
        }
        setError(null);
        setState("ready");
        autoRetryRef.current = 0;
      })
      .catch((e) => {
        // 只有当前 effect 自己已作废（依赖变化或卸载）才忽略；否则绝不静默停在 spinner。
        if (cancelled || ctrl.signal.aborted) return;
        const err = toAppError(e);
        if (err.code === "RENDER_CANCELLED") {
          // 取消后若存在更新 generation 必须重新发起渲染。
          if (adapter.getGeneration() > generation) {
            const targetGen = adapter.getGeneration();
            if (getTab(tabId).generation !== targetGen) patchTab(tabId, { generation: targetGen });
            scheduleRetry(60);
            return;
          }
          if (autoRetryRef.current < 3) {
            autoRetryRef.current += 1;
            scheduleRetry(120 * autoRetryRef.current);
            return;
          }
          setError(makeError("RENDER_CANCELLED", "渲染请求多次被中断，请点击重试恢复显示"));
          setState("error");
          return;
        }
        if (err.code === "RENDER_TIMEOUT" && visibleRef.current && autoRetryRef.current < 1) {
          autoRetryRef.current += 1;
          scheduleRetry(250);
          return;
        }
        if (err.code === "SNAPSHOT_GONE") {
          if (recoveringRef.current) return;
          recoveringRef.current = true;
          void adapter.recoverSnapshot().then((ok) => {
            recoveringRef.current = false;
            if (!ok && !cancelled) {
              setError(err);
              setState("error");
            }
          });
          return;
        }
        setError(err);
        setState("error");
      });
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      ctrl.abort();
    };
  }, [adapter, page, bitmapScale, rotation, generation, retryTick, tabId]);

  /* Text layer (cached LRU 40, max 2 concurrent requests in adapter). */
  const docKey = `${adapter.handle.docId}:${adapter.handle.rev}`;
  useEffect(() => {
    if (adapter.isPreview) return;
    let cancelled = false;
    adapter
      .loadPageText(page)
      .then((l) => {
        if (!cancelled) setLayer(l);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [adapter, page, docKey]);

  const retry = () => {
    autoRetryRef.current = 0;
    adapter.retryRender();
    setRetryTick((n) => n + 1);
  };

  const pageHits = hitsOnPage(view.searchOpen ? view.searchHits : [], page);
  const pageAnns = annotations.filter((a) => a.page === page);
  const fallbackCopy = layer && layer.spans.length === 0 && layer.plainText.trim().length > 0;
  /** M2 annotations: anchor { kind:"pdf", page(1-based), rects normalized to displayed page box }. */
  const m2Anns = pageAnns
    .map((a) => ({ a, anchor: a.anchor as Partial<PdfAnchor> | null }))
    .filter(({ anchor }) => anchor?.kind === "pdf" && Array.isArray(anchor.rects) && anchor.rects.length > 0);

  return (
    <div
      className="pdf-page"
      data-page={page}
      data-state={state}
      style={{
        width: `${dims.width}px`,
        height: state === "error" ? undefined : `${dims.height}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        className={`pdf-bitmap${invert ? " pdf-invert" : ""}`}
        style={{ width: `${dims.width}px`, height: `${dims.height}px` }}
      />
      <div className="pdf-rotor" style={rotorStyle}>
        {layer ? <PdfTextLayer layer={layer} cssScale={cssScale} selectable={state === "ready"} /> : null}
        <div className="pdf-annotation-layer">
          {pageHits.map(({ hit, index }) =>
            hit.quads.map((q, qi) => (
              <div
                key={`${hit.id}-${qi}`}
                className={`pdf-search-hit${index === view.searchIndex ? " current" : ""}`}
                style={{
                  left: `${q.x * cssScale}px`,
                  top: `${q.y * cssScale}px`,
                  width: `${q.w * cssScale}px`,
                  height: `${q.h * cssScale}px`,
                }}
              />
            )),
          )}
          {pageAnns.map((a) => {
            const anchor = a.anchor as { quads?: Array<{ x: number; y: number; w: number; h: number }> } | null;
            const quads = anchor?.quads ?? [];
            return quads.map((q, qi) => (
              <div
                key={`${a.id}-${qi}`}
                data-ann-id={a.id}
                className={`pdf-ann-mark ann-${a.color} ann-${a.kind}${pulse?.id === a.id ? " is-pulse" : ""}`}
                title={a.note || a.quote}
                style={{
                  left: `${q.x * cssScale}px`,
                  top: `${q.y * cssScale}px`,
                  width: `${q.w * cssScale}px`,
                  height: `${q.h * cssScale}px`,
                }}
              />
            ));
          })}
        </div>
      </div>
      <div className="pdf-m2-layer">
        {pageHits.map(({ hit, index }) =>
          (hit.rects ?? []).map((r, ri) => (
            <div
              key={`m2-${hit.id}-${ri}`}
              className={`pdf-search-hit${index === view.searchIndex ? " current" : ""}`}
              style={{
                left: `${r.x * dims.width}px`,
                top: `${r.y * dims.height}px`,
                width: `${r.w * dims.width}px`,
                height: `${r.h * dims.height}px`,
              }}
            />
          )),
        )}
        {m2Anns.map(({ a, anchor }) =>
          (anchor?.rects ?? []).map((q, qi) => (
            <div
              key={`m2-${a.id}-${qi}`}
              data-ann-id={a.id}
              className={`pdf-ann-mark ann-${a.color} ann-${a.kind}${pulse?.id === a.id ? " is-pulse" : ""}`}
              title={a.note || a.quote}
              style={{
                left: `${q[0] * dims.width}px`,
                top: `${q[1] * dims.height}px`,
                width: `${q[2] * dims.width}px`,
                height: `${q[3] * dims.height}px`,
              }}
            />
          )),
        )}
      </div>
      {fallbackCopy && layer ? <PdfCopyPageButton text={layer.plainText} /> : null}
      {state === "loading" && !adapter.isPreview ? <div className="pdf-page-loading" aria-hidden="true" /> : null}
      {state === "error" && error ? (
        <PageError
          error={error}
          onRetry={retry}
          onFitWidth={() => adapter.setZoom("fit-width")}
        />
      ) : null}
    </div>
  );
}

function PageError({
  error,
  onRetry,
  onFitWidth,
}: {
  error: AppErrorPayload;
  onRetry: () => void;
  onFitWidth: () => void;
}) {
  let title = "此页无法显示";
  let desc = "文件可能已损坏或不完整。";
  if (error.code === "RENDER_TIMEOUT") {
    title = "此页渲染超时";
    desc = "页面内容较复杂，可以重试或降低缩放。";
  } else if (error.code === "BUDGET_EXCEEDED") {
    title = "此页暂未渲染";
    desc = "内存紧张，请关闭部分标签后重试。";
  } else if (error.code === "INVALID_ARGUMENT") {
    title = "请求参数有误，请重试";
    desc = error.message || "";
  } else if (error.code === "IO_ERROR") {
    title = "页面位图加载失败";
    desc = error.message || "无法通过 quire-asset 协议读取页面图像，请重试。";
  } else if (error.code === "RENDER_CANCELLED") {
    title = "页面渲染被中断";
    desc = error.message || "渲染请求被取消，请点击重试恢复显示。";
  } else if (error.message) {
    desc = error.message;
  }
  return (
    <div className="pdf-page-error" role="alert">
      <IconAlert size={20} />
      <div className="pdf-page-error-title">{title}</div>
      {desc ? <div className="pdf-page-error-desc">{desc}</div> : null}
      <div className="pdf-page-error-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>重试此页</button>
        {error.code === "RENDER_TIMEOUT" ? (
          <button type="button" className="btn btn-sm" onClick={onFitWidth}>适合宽度</button>
        ) : null}
      </div>
    </div>
  );
}