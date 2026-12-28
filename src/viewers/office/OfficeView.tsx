import { useEffect, useState, type ReactNode } from "react";
import type { OfficeContextCallback, OfficeDocKind, OfficeLocation } from "../../lib/officePosition";
import { useOfficeDocument, type OfficeJumpRequest, type OfficeXlsxViewer } from "./useOfficeDocument";
import type { OfficeLegacyDoc } from "./legacyDoc";
import PptxPresenterOverlay from "./PptxPresenterOverlay";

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

  const total = Math.max(1, slideCount);
  const slides = Array.from({ length: total }, (_, i) => ({ index: i, title: `第 ${i + 1} 张幻灯片` }));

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
          renderSlide={(i) => (
            <div className="m3-presenter-slide">
              <div className="m3-presenter-slide-kicker">PPTX 放映</div>
              <h1>第 {i + 1} 张幻灯片</h1>
              <p>共 {total} 张 · 方向键 / 空格翻页 · L 激光红点 · Esc 退出</p>
            </div>
          )}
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