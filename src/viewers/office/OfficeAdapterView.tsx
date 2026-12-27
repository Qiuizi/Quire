import { useEffect, useReducer, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import type { OfficeAdapter } from "./OfficeAdapter";
import { toLegacyOfficeDoc } from "./legacyDoc";
import { fetchRawBytes } from "../../services/assetProtocol";
import OfficeView from "./OfficeView";

export default function OfficeAdapterView({ tabId }: { tabId: string }) {
  void tabId;
  const adapter = useCurrentAdapter() as OfficeAdapter;
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const off = adapter.subscribe(force);
    return () => {
      off();
    };
  }, [adapter]);

  const handle = adapter.handle;
  const legacyDoc = toLegacyOfficeDoc(handle);
  const loadBytes = (signal?: AbortSignal): Promise<ArrayBuffer> =>
    fetchRawBytes(handle.rawUrl, handle.docId, signal);

  return (
    <div className="office-canvas">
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
      />
    </div>
  );
}