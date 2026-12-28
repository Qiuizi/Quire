import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

/**
 * 双文档分屏容器：左右 Pane + 4px 分隔手柄（热区 8px），单侧最小 360px。
 * 同步滚动按滚动进度比例同步。
 */
export default function SplitCanvas({
  leftPercent,
  onLeftPercent,
  syncScroll,
  onToggleSyncScroll,
  onCloseSplit,
  primary,
  secondary,
}: {
  leftPercent: number;
  onLeftPercent: (p: number) => void;
  syncScroll: boolean;
  onToggleSyncScroll: () => void;
  onCloseSplit: () => void;
  primary: ReactNode;
  secondary: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    onLeftPercent(((e.clientX - rect.left) / rect.width) * 100);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  /* 按滚动比例同步两侧滚动容器。 */
  useEffect(() => {
    if (!syncScroll) return;
    const root = rootRef.current;
    if (!root) return;
    const panes = Array.from(root.querySelectorAll<HTMLElement>(".m2-split-pane"));
    const scrollers = panes.map((p) => p.querySelector<HTMLElement>(".pdf-viewer-scroll, .pdf-scroll, .flow-scroll, .flow-edit-scroll, [data-xlsx-viewport-input], .pageops-grid-scroll, .canvas-scroll, .office-host, .office-scroll"));
    if (scrollers.length < 2) return;
    let lock = false;
    const handlers: Array<() => void> = [];
    scrollers.forEach((el, idx) => {
      if (!el) return;
      const other = scrollers[1 - idx];
      if (!other) return;
      const onScroll = () => {
        if (lock) return;
        lock = true;
        const max = Math.max(1, el.scrollHeight - el.clientHeight);
        const otherMax = Math.max(1, other.scrollHeight - other.clientHeight);
        other.scrollTop = Math.round((el.scrollTop / max) * otherMax);
        requestAnimationFrame(() => { lock = false; });
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      handlers.push(() => el.removeEventListener("scroll", onScroll));
    });
    return () => handlers.forEach((off) => off());
  }, [syncScroll, primary, secondary]);

  return (
    <div className="m2-split" ref={rootRef}>
      <div className="m2-split-microbar glass" role="toolbar" aria-label="分屏对照">
        <button
          type="button"
          className={`m2-split-microbtn${syncScroll ? " is-active" : ""}`}
          aria-pressed={syncScroll}
          title={syncScroll ? "同步滚动：开（跨格式按进度同步）" : "同步滚动：关"}
          onClick={onToggleSyncScroll}
        >
          <span className="m2-split-dot" aria-hidden="true" />
          同步滚动
        </button>
        <span className="m2-split-microsep" aria-hidden="true" />
        <button type="button" className="m2-split-microbtn" title="退出分屏" onClick={onCloseSplit}>
          退出分屏
        </button>
      </div>
      <div className="m2-split-pane is-primary" style={{ flexBasis: `${leftPercent}%` }}>{primary}</div>
      <div
        className="m2-split-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整分屏比例"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        <span className="m2-split-handle-line" />
      </div>
      <div className="m2-split-pane is-secondary" style={{ flexBasis: `${100 - leftPercent}%` }}>{secondary}</div>
    </div>
  );
}