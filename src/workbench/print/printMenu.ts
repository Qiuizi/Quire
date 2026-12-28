import type { AdapterRuntime } from "../../viewers/adapter";
import { getDocxEdit } from "../../stores/docxEditStore";
import { getEditState } from "../../stores/editStore";
import { toast } from "../../stores/notificationStore";
import { printHtmlDocument, printNoticeForUnsavedDocx, probePrintCapabilities } from "./printController";

/** Unified print action shared by Row 2「更多」、Ctrl+P 与 Ctrl+K 命令面板。 */
export async function runPrintForTab(adapter: AdapterRuntime): Promise<void> {
  const cap = await probePrintCapabilities();
  if (!cap.webviewPrint) {
    toast("当前环境不支持系统打印");
    return;
  }
  const docxDirty = adapter.kind === "docx" && getDocxEdit().dirty;
  const textDirty = adapter.kind === "markdown" || adapter.kind === "text" ? getEditState(adapter.handle.tabId).dirty : false;
  const notice = printNoticeForUnsavedDocx(docxDirty || textDirty);
  if (notice) toast(notice);
  const res = await printHtmlDocument({
    onState: (s) => {
      if (s.phase === "failed") toast(s.errorCode === "PRINT_UNAVAILABLE" ? "当前环境不支持系统打印" : "打印失败，可重试");
    },
  });
  if (res === "failed") toast("打印失败，可重试");
}