import { getTabRecord, useWorkspace } from "../stores/workspaceStore";
import LibraryToolbar from "./toolbars/LibraryToolbar";
import PdfReadToolbar from "./toolbars/PdfReadToolbar";
import PdfPageOpsToolbar from "./toolbars/PdfPageOpsToolbar";
import FlowReadToolbar from "./toolbars/FlowReadToolbar";
import OfficeReadToolbar from "./toolbars/OfficeReadToolbar";
import { usePageOps } from "../viewers/pdf/pageops/pageOpsModel";

/** Row 2: toolbar groups are selected from adapter capabilities, never from format-specific logic here. */
export default function ContextToolbar({
  tabId,
  onOpenSettings,
}: {
  tabId: string | null;
  onOpenSettings: () => void;
}) {
  const ws = useWorkspace();
  const pageOps = usePageOps(tabId ?? "__none__");
  const rec = tabId ? (ws.tabs.find((t) => t.id === tabId) ?? getTabRecord(tabId)) : null;
  const adapter = rec?.status === "open" ? rec.adapter : null;

  let content;
  if (!tabId) {
    content = <LibraryToolbar />;
  } else if (!rec || rec.status === "opening" || !adapter) {
    content = <span className="wb-tb-title">{rec?.name ?? ""}</span>;
  } else {
    const caps = adapter.capabilities;
    if (caps.pageNavigation && caps.rotation) {
      content = pageOps.active
        ? <PdfPageOpsToolbar tabId={tabId} adapter={adapter} />
        : <PdfReadToolbar tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />;
    } else if (caps.typography) {
      content = <FlowReadToolbar tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />;
    } else {
      content = <OfficeReadToolbar tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />;
    }
  }

  return (
    <div className="wb-row2">
      <div className="wb-row2-inner">{content}</div>
    </div>
  );
}