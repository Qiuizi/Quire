import { useEffect, useRef, useState } from "react";
import type { PptxPresentation } from "@silurus/ooxml/pptx";

/**
 * M3-Fix: renders a real PPTX slide with the same @silurus/ooxml/pptx engine as the reader.
 * The slide is fitted into the fullscreen black stage with contain scaling and re-rendered on resize.
 */
export default function PptxPresenterSlide({
  presentation,
  slideIndex,
}: {
  presentation: PptxPresentation;
  slideIndex: number;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seqRef = useRef(0);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const aspect = Math.max(0.05, presentation.slideWidth / Math.max(1, presentation.slideHeight));

  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const availW = Math.max(120, rect.width);
      const availH = Math.max(80, rect.height);
      let w = availW;
      let h = w / aspect;
      if (h > availH) {
        h = availH;
        w = h * aspect;
      }
      const nextW = Math.round(w);
      const nextH = Math.round(h);
      setBox((prev) => (Math.abs(prev.w - nextW) < 2 && Math.abs(prev.h - nextH) < 2 ? prev : { w: nextW, h: nextH }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect]);

  useEffect(() => {
    if (box.w <= 0 || box.h <= 0) return;
    const seq = ++seqRef.current;
    let cancelled = false;
    setReady(false);
    setFailed(false);
    void (async () => {
      try {
        // Render into a private canvas first, then copy atomically to the visible canvas.
        // This avoids two fast slide flips racing on the same canvas surface.
        const off = document.createElement("canvas");
        const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        await presentation.renderSlide(off, slideIndex, { width: box.w, dpr });
        if (cancelled || seqRef.current !== seq) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = off.width;
        canvas.height = off.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("2d canvas unavailable");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(off, 0, 0);
        canvas.style.width = `${box.w}px`;
        canvas.style.height = `${box.h}px`;
        setReady(true);
      } catch {
        if (!cancelled && seqRef.current === seq) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [presentation, slideIndex, box.w, box.h]);

  return (
    <div className="m3-presenter-slide-surface" ref={surfaceRef} data-slide-index={slideIndex}>
      <canvas
        ref={canvasRef}
        className={`m3-presenter-canvas${ready ? " is-ready" : ""}`}
        aria-label={`幻灯片 ${slideIndex + 1}`}
      />
      {!ready && !failed ? <span className="m3-presenter-slide-loading" role="status">正在渲染幻灯片…</span> : null}
      {failed ? <span className="m3-presenter-slide-loading" role="alert">幻灯片渲染失败</span> : null}
    </div>
  );
}