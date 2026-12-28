import type { ReactNode } from "react";
import type { OfficeContextCallback, OfficeDocKind, OfficeLocation } from "../../lib/officePosition";
import { useOfficeDocument, type OfficeJumpRequest, type OfficeXlsxViewer } from "./useOfficeDocument";
import type { OfficeLegacyDoc } from "./legacyDoc";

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
  const { hostRef, loading, partial } = useOfficeDocument({
    doc,
    kind,
    loadBytes,
    onPresented,
    onFailed,
    onLocationChange,
    onNotice,
    jumpRequest,
    onContext,
    onPartial,
    onXlsxViewer,
  });
  return (
    <div className={`office-view ${active ? "" : "is-hidden"}`}>
      <div className="office-host" ref={hostRef} />
      {overlay}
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