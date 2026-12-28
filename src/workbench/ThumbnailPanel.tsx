import { useEffect, useMemo, useRef, useState } from "react";
import type { AdapterRuntime } from "../viewers/adapter";
import { useAppearance, useTheme } from "../stores/appearanceStore";
import { canonicalPath } from "../lib/recent";
import { useTabView } from "../stores/viewerStore";
import ThumbnailModeSwitch from "./ThumbnailModeSwitch";
import { ensurePageOpsPermissions } from "../viewers/pdf/pageops/pageOpsModel";

const THUMB_W = 96;
const THUMB_H = 128;
const ROW_H = 158;
const GAP = 12;

type QueueTask<T> = () => Promise<T>;

function useLimiter(max: number) {
  const state = useRef({ active: 0, queue: [] as Array<() => void> });
  return useMemo(() => {
    const next = () => {
      const s = state.current;
      if (s.active >= max || s.queue.length === 0) return;
      s.active += 1;
      const run = s.queue.shift()!;
      run();
    };
    return <T,>(task: QueueTask<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        state.current.queue.push(() => {
          task()
            .then(resolve, reject)
            .finally(() => {
              state.current.active -= 1;
              next();
            });
        });
        next();
      });
  }, [max]);
}

export default function ThumbnailPanel({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const view = useTabView(tabId);
  const appearance = useAppearance();
  const { resolved: theme } = useTheme();
  const count = view.pageCount ?? adapter.location().pageCount ?? 0;
  const current = view.page ?? 0;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(480);
  const rafRef = useRef(0);
  const limiter = useLimiter(2);
  const invert = theme === "dark" && (appearance.invertByPath[canonicalPath(adapter.handle.path)] ?? false);
  const isPdfPageOps = adapter.kind === "pdf";

  useEffect(() => {
    if (isPdfPageOps) void ensurePageOpsPermissions(tabId, adapter);
  }, [isPdfPageOps, tabId, adapter]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      setScrollTop(scrollRef.current?.scrollTop ?? 0);
    });
  };

  if (!adapter.capabilities.thumbnails) {
    return <div className="wb-drawer-empty">此文档没有缩略图</div>;
  }
  const header = isPdfPageOps ? <ThumbnailModeSwitch tabId={tabId} adapter={adapter} /> : null;
  if (count <= 0) return <div className="thumb-panel-wrap">{header}<div className="wb-drawer-empty">正在准备缩略图…</div></div>;

  const rows = Math.ceil(count / 2);
  const startRow = Math.max(0, Math.floor((scrollTop - viewportH) / ROW_H));
  const endRow = Math.min(rows - 1, Math.ceil((scrollTop + viewportH * 2) / ROW_H));
  const indices: number[] = [];
  for (let r = startRow; r <= endRow; r++) {
    indices.push(r * 2);
    if (r * 2 + 1 < count) indices.push(r * 2 + 1);
  }
  const topPad = startRow * ROW_H;
  const bottomPad = Math.max(0, (rows - 1 - endRow) * ROW_H);

  return (
    <div className="thumb-panel-wrap">
      {header}
      <div className="thumb-scroll" ref={scrollRef} onScroll={onScroll}>
      <div style={{ paddingTop: topPad, paddingBottom: bottomPad }}>
        <div className="thumb-grid" style={{ columnGap: GAP, rowGap: GAP }}>
          {indices.map((idx) => (
            <ThumbItem
              key={`${adapter.handle.docId}:${adapter.handle.rev}:${idx}`}
              index={idx}
              active={idx === current}
              adapter={adapter}
              generation={view.generation}
              dpr={dpr}
              invert={invert}
              limiter={limiter}
              onOpen={() => adapter.goToPage(idx)}
            />
          ))}
        </div>
      </div>
    </div>
    </div>
  );
}

function ThumbItem({
  index,
  active,
  adapter,
  generation,
  dpr,
  invert,
  limiter,
  onOpen,
}: {
  index: number;
  active: boolean;
  adapter: AdapterRuntime;
  generation: number;
  dpr: number;
  invert: boolean;
  limiter: <T>(task: QueueTask<T>) => Promise<T>;
  onOpen: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [url, setUrl] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const autoRetryRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = 0;
    const ctrl = new AbortController();
    let releaseFn: (() => void) | null = null;
    const scheduleRetry = (delayMs: number) => {
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => {
        if (!cancelled && !ctrl.signal.aborted) setRetryTick((n) => n + 1);
      }, delayMs);
    };
    setState("loading");
    setUrl(null);
    limiter(() => {
      if (cancelled) throw new DOMException("aborted", "AbortError");
      return adapter.thumbnail({
        index,
        cssWidth: THUMB_W,
        dpr,
        generation,
        signal: ctrl.signal,
      });
    })
      .then((res) => {
        if (cancelled) {
          res.release();
          return;
        }
        if (typeof res.source === "string") {
          setUrl(res.source);
          releaseFn = res.release;
          setState("ready");
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) {
          res.release();
          return;
        }
        const cw = Math.round(THUMB_W * dpr);
        const ch = Math.round(THUMB_H * dpr);
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          try {
            ctx.clearRect(0, 0, cw, ch);
            const s = Math.min(cw / res.width, ch / res.height);
            const dw = res.width * s;
            const dh = res.height * s;
            ctx.drawImage(res.source, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
          } catch {
            throw new Error("thumbnail draw failed");
          }
        }
        releaseFn = res.release;
        autoRetryRef.current = 0;
        setState("ready");
      })
      .catch((e: unknown) => {
        if (cancelled || ctrl.signal.aborted) return;
        const code = (e as { code?: string } | null)?.code;
        const name = (e as { name?: string } | null)?.name;
        if (code === "RENDER_CANCELLED" || name === "AbortError") {
          // 非自身卸载导致的取消：有界自动重试；仍失败则退出 loading 并给出重试入口。
          if (autoRetryRef.current < 3) {
            autoRetryRef.current += 1;
            scheduleRetry(120 * autoRetryRef.current);
            return;
          }
        }
        setState("error");
      });
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      ctrl.abort();
      if (releaseFn) {
        releaseFn();
        releaseFn = null;
      }
    };
  }, [adapter, index, dpr, generation, limiter, retryTick]);

  const onRetryClick = (e: { stopPropagation: () => void; preventDefault: () => void }) => {
    e.preventDefault();
    e.stopPropagation();
    autoRetryRef.current = 0;
    setRetryTick((n) => n + 1);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`thumb-item${active ? " is-active" : ""}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) onOpen();
      }}
      title={`第 ${index + 1} 页`}
    >
      <span className="thumb-frame">
        {url ? (
          <img src={url} alt="" className={invert ? "pdf-invert" : ""} />
        ) : (
          <canvas
            ref={canvasRef}
            className={`thumb-canvas${invert ? " pdf-invert" : ""}`}
            style={{ width: `${THUMB_W}px`, height: `${THUMB_H}px` }}
          />
        )}
        {state === "loading" ? <span className="thumb-loading" aria-hidden="true" /> : null}
        {state === "error" ? (
          <span className="thumb-error" role="alert">
            <span className="thumb-error-text">加载失败</span>
            <button type="button" className="thumb-retry-btn" onClick={onRetryClick}>
              重试
            </button>
          </span>
        ) : null}
      </span>
      <span className="thumb-label">{index + 1}</span>
    </div>
  );
}