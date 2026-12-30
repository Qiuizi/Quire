import type { AdapterRuntime } from "../../viewers/adapter";
import { getDocxEdit } from "../../stores/docxEditStore";
import { getEditState } from "../../stores/editStore";
import { toast } from "../../stores/notificationStore";
import { printNoticeForUnsavedDocx } from "./printController";

/** Unified print action shared by Row 2「更多」、Ctrl+P 与 Ctrl+K 命令面板。 */
export async function runPrintForTab(adapter: AdapterRuntime): Promise<void> {
  if (adapter.kind === "pptx") { toast("PPTX 暂不支持导出 PDF"); return; }
  const docxDirty = adapter.kind === "docx" && getDocxEdit().dirty;
  const textDirty = adapter.kind === "markdown" || adapter.kind === "text" ? getEditState(adapter.handle.tabId ?? "").dirty : false;
  const notice = printNoticeForUnsavedDocx(docxDirty || textDirty);
  if (notice) toast(notice);
  window.dispatchEvent(new CustomEvent("quire:open-print-preview", { detail: { tabId: adapter.handle.tabId ?? undefined } }));
}
