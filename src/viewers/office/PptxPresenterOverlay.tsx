import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** Pure PPTX presentation navigation: arrows / space / PageUp/Down / Home/End. */
export function presenterStep(index: number, total: number, key: string): number | null {
  if (total <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown" || key === " " || key === "Space") return Math.min(total - 1, index + 1);
  if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp") return Math.max(0, index - 1);
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  return null;
}

/** M3-D pure frontend PPTX fullscreen presenter: black ink stage, auto-hiding 40px bar, local laser dot. */
export default function PptxPresenterOverlay({
  slides, startIndex = 0, onClose, renderSlide,
}: {
  slides: Array<{ index: number; title: string }>;
  startIndex?: number;
  onClose(): void;
  renderSlide?: (slideIndex: number) => ReactNode;
}) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(slides.length - 1, startIndex)));
  const startAppliedRef = useRef(slides.length > 1 || startIndex <= 0);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [laser, setLaser] = useState(false);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const hideTimer = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const wake = useCallback(() => {
    setChromeVisible(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChromeVisible(false), 2500);
  }, []);

  useEffect(() => {
    // Best-effort real fullscreen: hides the 5-slot workbench shell behind the presenter stage.
    if (rootRef.current && typeof rootRef.current.requestFullscreen === "function" && !document.fullscreenElement) {
      void rootRef.current.requestFullscreen().catch(() => undefined);
    }
    return () => {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    setIndex((i) => Math.min(Math.max(0, slides.length - 1), i));
    if (!startAppliedRef.current && slides.length > 1) {
      startAppliedRef.current = true;
      setIndex(Math.max(0, Math.min(slides.length - 1, startIndex)));
    }
  }, [slides.length, startIndex]);

  useEffect(() => {
    wake();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key.toLowerCase() === "l") { setLaser((v) => !v); return; }
      const next = presenterStep(index, slides.length, e.key);
      if (next != null) { e.preventDefault(); setIndex(next); wake(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(hideTimer.current);
    };
  }, [index, slides.length, onClose, wake]);

  const go = (delta: number) => { setIndex((i) => Math.max(0, Math.min(slides.length - 1, i + delta))); wake(); };
  const slide = slides[index];
  return (
    <div
      ref={rootRef}
      className="m3-presenter"
      role="dialog"
      aria-modal="true"
      aria-label="演示放映"
      data-index={index}
      onMouseMove={(e) => { wake(); setPointer({ x: e.clientX, y: e.clientY }); }}
      onPointerDown={(e) => { wake(); setPointer({ x: e.clientX, y: e.clientY }); }}
    >
      <div className="m3-presenter-stage">
        {renderSlide && slide ? renderSlide(slide.index) : <h1>{slide?.title ?? "空白幻灯片"}</h1>}
      </div>
      {chromeVisible ? (
        <div className="m3-presenter-bar glass" role="toolbar" aria-label="放映控制">
          <button type="button" disabled={index <= 0} onClick={() => go(-1)}>上一页</button>
          <span className="m3-presenter-count">{index + 1} / {slides.length}</span>
          <button type="button" disabled={index >= slides.length - 1} onClick={() => go(1)}>下一页</button>
          <button type="button" aria-pressed={laser} title="激光红点（L）" onClick={() => setLaser((v) => !v)}>L 激光</button>
          <button type="button" onClick={onClose}>Esc 退出</button>
        </div>
      ) : null}
      {laser ? <span className="m3-laser-dot" style={{ left: pointer.x, top: pointer.y }} aria-hidden="true" /> : null}
    </div>
  );
}