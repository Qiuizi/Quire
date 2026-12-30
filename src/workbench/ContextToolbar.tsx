import { getTabRecord, useWorkspace } from "../stores/workspaceStore";
import LibraryToolbar from "./toolbars/LibraryToolbar";
import PdfReadToolbar from "./toolbars/PdfReadToolbar";
import PdfPageOpsToolbar from "./toolbars/PdfPageOpsToolbar";
import FlowReadToolbar from "./toolbars/FlowReadToolbar";
import OfficeReadToolbar from "./toolbars/OfficeReadToolbar";
import { usePageOps } from "../viewers/pdf/pageops/pageOpsModel";
import { useSplit } from "../stores/splitStore";
import { useSplitWorkspace } from "../stores/splitWorkspaceStore";
import DocxEditToolbar from "./toolbars/DocxEditToolbar";
import CsvEditToolbar from "./toolbars/CsvEditToolbar";
import CodeEditToolbar from "./toolbars/CodeEditToolbar";
import HtmlToolbar from "./toolbars/HtmlToolbar";
import ImageToolbar from "./toolbars/ImageToolbar";
import { useDocxEdit, setDocxEditing, undDocxPatch, redoDocxPatch } from "../stores/docxEditStore";
import { docxApplyAlign, docxApplyList, docxApplyRunToggle, docxApplyStrike, docxApplyStyle, docxOverwriteFlow, docxSaveAsFlow, selectedListKind } from "../viewers/office/docxEditActions";
import { runPrintForTab } from "./print/printMenu";

/** Row 2: toolbar groups are selected from adapter capabilities, never from format-specific logic here. */
export default function ContextToolbar({ tabId }: { tabId: string | null }) {
  const ws = useWorkspace();
  const split = useSplit();
  const sw = useSplitWorkspace();
  // M3-Fix: the shared Row 2 follows the focused split pane, not always the primary tab.
  const secondaryId = split.splitTabId && ws.tabs.some((t) => t.id === split.splitTabId) ? split.splitTabId : null;
  const effectiveTabId = tabId && secondaryId && secondaryId !== tabId && sw.focusedPane === "secondary"
    ? secondaryId
    : tabId;
  const pageOps = usePageOps(effectiveTabId ?? "__none__");
  const docxEdit = useDocxEdit();
  const rec = effectiveTabId ? (ws.tabs.find((t) => t.id === effectiveTabId) ?? getTabRecord(effectiveTabId)) : null;
  const adapter = rec?.status === "open" ? rec.adapter : null;

  let content;
  if (!tabId) {
    content = <LibraryToolbar />;
  } else if (!rec || rec.status === "opening" || !adapter) {
    content = <span className="wb-tb-title">{rec?.name ?? ""}</span>;
  } else if (adapter.kind === "docx" && docxEdit.active && docxEdit.activeTabId === effectiveTabId) {
    const session = docxEdit.session;
    content = (
      <DocxEditToolbar
        tabId={effectiveTabId!}
        adapter={adapter}
        actions={{
          saveState: docxEdit.saveState,
          onUndo: undDocxPatch,
          onRedo: redoDocxPatch,
          onStyle: docxApplyStyle,
          onBold: () => docxApplyRunToggle("bold"),
          onItalic: () => docxApplyRunToggle("italic"),
          onUnderline: () => docxApplyRunToggle("underline"),
          onStrike: docxApplyStrike,
          onAlign: docxApplyAlign,
          onMode: () => setDocxEditing(effectiveTabId!, false),
          onMore: () => undefined,
          onSaveAs: () => void docxSaveAsFlow(adapter),
          onOverwrite: () => void docxOverwriteFlow(),
          overwriteAllowed: session?.overwriteAllowed !== false,
          onPrint: () => void runPrintForTab(adapter),
          listKind: selectedListKind(docxEdit.blocks, docxEdit.selectedIndex),
          listDisabled: docxEdit.session?.editable === false,
          onList: docxApplyList,
          linkDisabled: docxEdit.session?.editable === false,
          onLink: () => window.dispatchEvent(new CustomEvent("quire:docx-link-open", { detail: { tabId: effectiveTabId } })),
        }}
      />
    );
  } else if (adapter.kind === "csv") {
    content = <CsvEditToolbar tabId={effectiveTabId!} adapter={adapter} />;
  } else if (adapter.kind === "code") {
    content = <CodeEditToolbar key={effectiveTabId ?? undefined} adapter={adapter} />;
  } else if (adapter.kind === "html") {
    content = <HtmlToolbar key={effectiveTabId ?? undefined} tabId={effectiveTabId!} adapter={adapter} />;
  } else if (adapter.kind === "image") {
    content = <ImageToolbar key={effectiveTabId ?? undefined} tabId={effectiveTabId!} adapter={adapter} />;
  } else {
    const caps = adapter.capabilities;
    if (caps.pageNavigation && caps.rotation) {
      content = pageOps.active
        ? <PdfPageOpsToolbar tabId={effectiveTabId!} adapter={adapter} />
        : <PdfReadToolbar tabId={effectiveTabId!} adapter={adapter} />;
    } else if (caps.typography) {
      content = <FlowReadToolbar tabId={effectiveTabId!} adapter={adapter} />;
    } else {
      content = <OfficeReadToolbar tabId={effectiveTabId!} adapter={adapter} />;
    }
  }

  return (
    <div className="wb-row2">
      <div className="wb-row2-inner">
        {split.splitTabId && tabId ? (
          <span
            className="m3-focus-pill"
            data-pane={sw.focusedPane}
            title={`${sw.focusedPane === "primary" ? "左栏" : "右栏"}：${rec?.name ?? ""}（F6 切换焦点）`}
          >
            {rec?.name ?? "文档"}
          </span>
        ) : null}
        {content}
      </div>
    </div>
  );
}



