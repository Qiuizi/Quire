import { useEffect, useRef, useState } from "react";
import type { AdapterRuntime } from "../../adapter";
import type { PageEntry } from "./pageOpsModel";

type QueueTask<T> = () => Promise<T>;

const queueState = { active: 0, queue: [] as Array<() => void> };
function nextQueue(): void {
  if (queueState.active >= 2 || queueState.queue.length === 0) return;
  queueState.active += 1;
  queueState.queue.shift()!();
}
/** Shared 2-slot render limiter for page-management thumbnails (same budget as M1). */
function limitThumb<T>(task: QueueTask<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queueState.queue.push(() => {
      task().then(resolve, reject).finally(() => {
        queueState.active -= 1;
        nextQueue();
      });
    });
    nextQueue();
  });
}

export default function PageOpsThumb({
  adapter,
  entry,
  frameW,
  frameH,
  generation,
  dpr,
  invert,
}: {
  adapter: AdapterRuntime;
  entry: PageEntry;
  frameW: number;
  frameH: number;
  generation: number;
  dpr: number;
  invert: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (entry.src !== "orig" || entry.origPage == null) return;
    let cancelled = false;
    const ctrl = new AbortController();
    let releaseFn: (() => void) | null = null;
    setState("loading");
    limitThumb(() => adapter.thumbnail({
      index: entry.origPage as number,
      cssWidth: frameW,
      dpr,
      generation,
      signal: ctrl.signal,
    }))
      .then((res) => {
        if (cancelled) { res.release(); return; }
        const canvas = canvasRef.current;
        if (!canvas || typeof res.source === "string") { res.release(); setState(typeof res.source === "string" ? "error" : "ready"); return; }
        const cw = Math.max(1, Math.round(frameW * dpr));
        const ch = Math.max(1, Math.round(frameH * dpr));
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, cw, ch);
          const rot = (entry.rotation * Math.PI) / 180;
          const boxW = entry.rotation % 180 === 0 ? cw : ch;
          const boxH = entry.rotation % 180 === 0 ? ch : cw;
          const s = Math.min(boxW / res.width, boxH / res.height);
          ctx.save();
          ctx.translate(cw / 2, ch / 2);
          ctx.rotate(rot);
          ctx.drawImage(res.source, (-res.width * s) / 2, (-res.height * s) / 2, res.width * s, res.height * s);
          ctx.restore();
        }
        releaseFn = res.release;
        setState("ready");
      })
      .catch((e: unknown) => {
        if (cancelled || ctrl.signal.aborted) return;
        const code = (e as { code?: string } | null)?.code;
        if (code === "RENDER_CANCELLED") return;
        setState("error");
      });
    return () => {
      cancelled = true;
      ctrl.abort();
      releaseFn?.();
    };
  }, [adapter, entry.src, entry.origPage, entry.rotation, frameW, frameH, dpr, generation, retryTick]);

  if (entry.src === "inserted") {
    return (
      <div className="pageops-inserted" style={{ width: frameW, height: frameH }} title={entry.fileLabel}>
        <span className="pageops-inserted-badge">新</span>
        <span className="pageops-inserted-icon" aria-hidden="true">PDF</span>
        <span className="pageops-inserted-name">{entry.fileLabel ?? "合并页"}</span>
        <span className="pageops-inserted-no">第 {(entry.sourceIndex ?? 0) + 1} 页</span>
      </div>
    );
  }

  return (
    <span className="pageops-thumb-frame" style={{ width: frameW, height: frameH }}>
      <canvas ref={canvasRef} className={`pageops-thumb-canvas${invert ? " pdf-invert" : ""}`} style={{ width: frameW, height: frameH }} />
      {state === "loading" ? <span className="thumb-loading" aria-hidden="true" /> : null}
      {state === "error" ? (
        <button type="button" className="pageops-thumb-retry" onClick={(e) => { e.stopPropagation(); setRetryTick((n) => n + 1); }}>
          重试
        </button>
      ) : null}
    </span>
  );
}