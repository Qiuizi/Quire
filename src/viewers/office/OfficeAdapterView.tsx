import { useEffect, useMemo, useReducer, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import type { OfficeAdapter } from "./OfficeAdapter";
import { toLegacyOfficeDoc } from "./legacyDoc";
import { fetchRawBytes } from "../../services/assetProtocol";
import OfficeView from "./OfficeView";
import type { OfficeXlsxViewer } from "./useOfficeDocument";
import XlsxCellSelection from "./XlsxCellSelection";
import XlsxViewOverlay from "./XlsxViewOverlay";
import { setXlsxViewer } from "./xlsxEditModel";
import DocxEditor from "./DocxEditor";
import { useDocxEdit } from "../../stores/docxEditStore";

export default function OfficeAdapterView({ tabId }: { tabId: string }) {
  const adapter = useCurrentAdapter() as OfficeAdapter;
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [notice, setNotice] = useState<string | null>(null);
  const [xlsxViewer, setViewer] = useState<OfficeXlsxViewer | null>(null);

  useEffect(() => {
    const off = adapter.subscribe(force);
    return () => {
      off();
    };
  }, [adapter]);

  const handle = adapter.handle;
  const docxEdit = useDocxEdit();
  // 固定 legacyDoc 引用：adapter 内部状态通知触发的重渲染不应重排文档。
  const legacyDoc = useMemo(() => toLegacyOfficeDoc(handle), [handle]);
  const loadBytes = (signal?: AbortSignal): Promise<ArrayBuffer> =>
    fetchRawBytes(handle.rawUrl, handle.docId, signal);

  if (adapter.officeKind === "docx" && docxEdit.active && docxEdit.activeTabId === tabId) {
    return <DocxEditor />;
  }

  return (
    <div className="office-adapter-wrap">
      {notice ? (
        <div className="flow-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="link-btn" onClick={() => setNotice(null)}>关闭</button>
        </div>
      ) : null}
      <OfficeView
        doc={legacyDoc}
        kind={adapter.officeKind}
        active
        loadBytes={loadBytes}
        jumpRequest={adapter.getJumpRequest()}
        onPresented={() => adapter.markPresented()}
        onFailed={(message) => adapter.markFailed(message)}
        onLocationChange={(loc) => adapter.handleLocation(loc)}
        onNotice={(message) => setNotice(message)}
        onContext={(ctx) => adapter.handleContext(ctx)}
        onPartial={(partial, message) => {
          if (partial && message) setNotice(message);
        }}
        onXlsxViewer={(v) => {
          setXlsxViewer(tabId, v);
          setViewer(v);
        }}
        overlay={adapter.officeKind === "xlsx" ? (
          <><XlsxCellSelection tabId={tabId} adapter={adapter} viewer={xlsxViewer} /><XlsxViewOverlay tabId={tabId} adapter={adapter} viewer={xlsxViewer} /></>
        ) : undefined}
      />
    </div>
  );
}
