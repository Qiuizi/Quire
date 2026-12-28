import { useExportTask, cancelPdfAnnotationExport, progressPercent, errorMessageForPdfExport, resetExportTask } from "../../stores/exportTaskStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import { exportDocAnnotationsMarkdown, resolveDocKey } from "../../stores/annotationStore";
import { pickSavePath } from "../../services/system";
import { defaultMarkdownExcerptName, exportDoneMessage } from "../../services/exportNaming";
import { toast } from "../../stores/notificationStore";

/** Bottom-right non-blocking liquid-glass export progress bar with cancel, skipped list and Markdown fallback. */
export default function PdfExportProgressToast({ adapter }: { adapter?: AdapterRuntime | null }) {
  const task = useExportTask();
  if (task.phase === "idle" || task.phase === "inspecting") return null;
  const pct = progressPercent(task);
  const canFallback = task.phase === "failed" || task.phase === "partial";

  const fallbackMarkdown = async () => {
    if (!adapter) return;
    try {
      const docKey = await resolveDocKey(adapter.handle.docId, adapter.handle.rev);
      const target = await pickSavePath(defaultMarkdownExcerptName(adapter.handle.path), [{ name: "Markdown", extensions: ["md"] }]);
      if (!target) return;
      const res = await exportDocAnnotationsMarkdown(docKey, null, target, false, false);
      toast(exportDoneMessage("已改为导出 Markdown 摘录", target, `${res.annotationCount} 条批注`));
      resetExportTask();
    } catch {
      toast("Markdown 摘录导出失败，侧车批注不受影响");
    }
  };

  return (
    <div className="pdf-export-toast glass" role="status" aria-live="polite">
      {task.phase === "exporting" ? (
        <>
          <div className="pdf-export-row">
            <span>正在导出带批注的新 PDF…</span>
            <button type="button" onClick={() => void cancelPdfAnnotationExport()}>取消</button>
          </div>
          <div className="pdf-export-bar" data-indeterminate={pct == null ? "true" : "false"}>
            <span style={{ width: `${pct ?? 40}%` }} />
          </div>
          <small>{pct == null ? task.progress.phase || "写入中" : `${pct}%`}</small>
        </>
      ) : task.phase === "done" ? (
        <div className="pdf-export-row">
          <span>已导出带批注的新 PDF：{task.result?.written ?? 0} 条</span>
          <button type="button" aria-label="关闭" onClick={resetExportTask}>×</button>
        </div>
      ) : task.phase === "partial" ? (
        <div className="pdf-export-col">
          <div className="pdf-export-row">
            <span>部分成功：已写入 {task.result?.written ?? 0} 条，跳过 {task.result?.skipped.length ?? 0} 条</span>
            <button type="button" aria-label="关闭" onClick={resetExportTask}>×</button>
          </div>
          <details>
            <summary>查看跳过列表</summary>
            <ul>{(task.result?.skipped ?? []).map((s) => <li key={s.id}>{s.reason}</li>)}</ul>
          </details>
          {canFallback ? <button type="button" onClick={() => void fallbackMarkdown()}>改为导出 Markdown 摘录</button> : null}
        </div>
      ) : task.phase === "cancelled" ? (
        <div className="pdf-export-row"><span>已取消导出，原 PDF 未修改</span><button type="button" onClick={resetExportTask}>×</button></div>
      ) : (
        <div className="pdf-export-row">
          <span>{errorMessageForPdfExport(task.errorCode)}</span>
          <button type="button" onClick={() => void fallbackMarkdown()}>改为导出 Markdown 摘录</button>
          <button type="button" aria-label="关闭" onClick={resetExportTask}>×</button>
        </div>
      )}
    </div>
  );
}