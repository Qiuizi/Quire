//! M3-A export controller: inspect gate → pick new target → progress export → confirm only on TARGET_EXISTS.
import { isTauri } from "../services/env";
import { ipcM3 } from "../services/ipcM3";
import { pickSavePath } from "../services/system";
import { fileStem } from "../services/exportNaming";
import { dismissDialog, showDialog, toast } from "../stores/notificationStore";
import {
  exportGate, inspectPdfAnnotations, runPdfAnnotationExport, errorMessageForPdfExport,
} from "../stores/exportTaskStore";
import type { AdapterRuntime } from "../viewers/adapter";

function pdfExportName(path: string): string {
  return `${fileStem(path)}-带批注.pdf`;
}

export async function startExportAnnotatedPdf(adapter: AdapterRuntime, ids: string[] | null = null): Promise<void> {
  if (!isTauri) {
    toast("浏览器预览不写回 PDF");
    return;
  }
  try {
    const inspect = await inspectPdfAnnotations(adapter.handle.docId, adapter.handle.rev);
    const gate = exportGate(inspect);
    if (!gate.allowed) {
      toast(gate.reason ?? "当前 PDF 不支持导出批注");
      return;
    }
    if (inspect.exportableCount === 0) {
      toast("当前 PDF 没有可导出的批注");
      return;
    }
    const targetPath = await pickSavePath(pdfExportName(adapter.handle.path), [{ name: "PDF", extensions: ["pdf"] }]);
    if (!targetPath) return;
    const run = async (overwriteExisting: boolean) => {
      try {
        const res = await runPdfAnnotationExport({
          docId: adapter.handle.docId, rev: adapter.handle.rev, targetPath, ids, overwriteExisting,
        });
        if (res.skipped.length === 0) toast(`已导出带批注的新 PDF：${res.written} 条`);
      } catch (e) {
        const err = e as { code?: string };
        if (err?.code === "TARGET_EXISTS") {
          const dlg = showDialog({
            title: "目标文件已存在",
            description: "是否覆盖该目标新文件？原 PDF 不会被修改。",
            buttons: [
              { label: "取消", onClick: () => dismissDialog(dlg) },
              { label: "覆盖目标", primary: false, onClick: () => { dismissDialog(dlg); void run(true); } },
            ],
          });
        } else if (err?.code !== "RENDER_CANCELLED" && err?.code !== "CANCELLED") {
          toast(errorMessageForPdfExport(err?.code ?? null));
        }
      }
    };
    await run(false);
  } catch (e) {
    const err = e as { code?: string; details?: { reason?: string } };
    if (err?.details?.reason === "encrypted" || err?.code === "UNSUPPORTED_FORMAT") toast("加密 PDF 暂不支持批注写回");
    else if (err?.code === "PDF_SIGNED") toast("此 PDF 含数字签名，只能导出为新文件，无法覆盖原件");
    else toast("无法检查 PDF 批注权限，请稍后重试");
  }
}

export async function cancelExport(requestId: string): Promise<boolean> {
  return (await ipcM3.pdfAnnotationsExportCancel(requestId)).cancelled;
}