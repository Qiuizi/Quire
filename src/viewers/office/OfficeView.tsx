import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PptxPresentation } from "@silurus/ooxml/pptx";
import type { OfficeContextCallback, OfficeDocKind, OfficeLocation } from "../../lib/officePosition";
import { useOfficeDocument, type OfficeJumpRequest, type OfficeXlsxViewer } from "./useOfficeDocument";
import type { OfficeLegacyDoc } from "./legacyDoc";
import PptxPresenterOverlay from "./PptxPresenterOverlay";
import PptxPresenterSlide from "./PptxPresenterSlide";

export interface OfficeViewProps {
  doc: OfficeLegacyDoc;
  kind: OfficeDocKind;
  active: boolean;
  loadBytes: (signal?: AbortSignal) => Promise<ArrayBuffer>;
  onPresented: () => void;
  onFailed: (message: string) => void;
  onLocationChange?: (loc: OfficeLocation | null) => void;
  onNotice?: (message: string) => void;
  jumpRequest?: OfficeJumpRequest | null;
  onContext?: OfficeContextCallback;
  onPartial?: (partial: boolean, message?: string) => void;
  onXlsxViewer?: (viewer: OfficeXlsxViewer | null) => void;
  overlay?: ReactNode;
}

export default function OfficeView({
  doc,
  kind,
  active,
  loadBytes,
  onPresented,
  onFailed,
  onLocationChange,
  onNotice,
  jumpRequest,
  onContext,
  onPartial,
  onXlsxViewer,
  overlay,
}: OfficeViewProps) {
  const [slideCount, setSlideCount] = useState(0);
  const [presenting, setPresenting] = useState<{ startIndex: number; nonce: number } | null>(null);
  const [presentation, setPresentation] = useState<PptxPresentation | null>(null);
  const [presenterError, setPresenterError] = useState<string | null>(null);
  const loadBytesRef = useRef(loadBytes);
  loadBytesRef.current = loadBytes;
  const { hostRef, loading, partial } = useOfficeDocument({
    doc,
    kind,
    loadBytes,
    onPresented,
    onFailed,
    onLocationChange,
    onNotice,
    jumpRequest,
    onContext: (ctx) => {
      if (typeof ctx.slideCount === "number") setSlideCount(ctx.slideCount);
      onContext?.(ctx);
    },
    onPartial,
    onXlsxViewer,
  });

  useEffect(() => {
    if (kind !== "pptx") return;
    const onStart = (ev: Event) => {
      const detail = (ev as CustomEvent<{ startIndex?: number }>).detail;
      const startIndex = typeof detail?.startIndex === "number" ? detail.startIndex : 0;
      setPresenting({ startIndex, nonce: Date.now() });
    };
    window.addEventListener("quire:start-presenter", onStart);
    return () => window.removeEventListener("quire:start-presenter", onStart);
  }, [kind]);

  /* M3-Fix: real slideshow rendering via the same PPTX engine used by the reading view. */
  useEffect(() => {
    if (!presenting || kind !== "pptx") {
      setPresentation(null);
      setPresenterError(null);
      return;
    }
    let alive = true;
    let loaded: PptxPresentation | null = null;
    setPresentation(null);
    setPresenterError(null);
    void (async () => {
      try {
        const { PptxPresentation: Pptx } = await import("@silurus/ooxml/pptx");
        const bytes = await loadBytesRef.current();
        if (!alive) return;
        loaded = await Pptx.load(bytes);
        await loaded.waitUntilLayoutComplete?.();
        if (!alive) {
          loaded.destroy();
          return;
        }
        setPresentation(loaded);
        if (loaded.slideCount > 0) setSlideCount(loaded.slideCount);
      } catch {
        if (alive) setPresenterError("幻灯片渲染失败");
      }
    })();
    return () => {
      alive = false;
      try { loaded?.destroy(); } catch { /* ignore */ }
    };
  }, [presenting?.nonce, kind]);

  const total = Math.max(1, slideCount);
  const slides = Array.from({ length: total }, (_, i) => ({ index: i, title: `幻灯片 ${i + 1}` }));

  return (
    <div className={`office-view ${active ? "" : "is-hidden"}`}>
      <div className="office-host" ref={hostRef} />
      {overlay}
      {kind === "pptx" && presenting ? (
        <PptxPresenterOverlay
          key={presenting.nonce}
          slides={slides}
          startIndex={presenting.startIndex}
          onClose={() => setPresenting(null)}
          renderSlide={(i) => {
            if (presenterError) return <div className="m3-presenter-slide-error" role="alert">{presenterError}</div>;
            if (!presentation) return <div className="m3-presenter-slide-loading" role="status">正在载入幻灯片…</div>;
            return <PptxPresenterSlide presentation={presentation} slideIndex={i} />;
          }}
        />
      ) : null}
      {partial ? (
        <div className="office-partial-notice" data-testid="office-partial-notice" role="status">
          <span>部分内容未能完整加载，可能存在缺失。</span>
        </div>
      ) : null}
      {loading ? (
        <div className="office-loading" role="status">
          <span className="spinner" />
          <span>正在排版…</span>
        </div>
      ) : null}
    </div>
  );
}