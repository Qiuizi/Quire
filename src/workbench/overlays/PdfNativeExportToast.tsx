import { cancelNativeExportTask, removeNativeExportTask, useNativeExportTasks } from "../../stores/nativePdfTaskStore";
import { ipcV040 } from "../../services/ipcV040";
import { toast } from "../../stores/notificationStore";
import { openPath } from "../../stores/workspaceStore";

export default function PdfNativeExportToast() {
  const tasks = useNativeExportTasks();
  if (!tasks.length) return null;
  const reveal = async (path: string) => {
    try { await ipcV040.revealInFolder(path); }
    catch (e) {
      const err = e as { code?: string; details?: { reason?: string } };
      toast(err.code === "NOT_FOUND" ? "文件已不存在" : err.details?.reason === "pathNotAllowed" ? "只能定位书库中的文档或本次保存、导出的文件" : "无法打开文件夹");
    }
  };
  return (
    <div className="pdf-export-toast pdf-export-toast-stack" role="status" style={{ position: "fixed", right: 18, bottom: 18, zIndex: 400, display: "flex", flexDirection: "column", gap: 8 }}>
      {tasks.map((t) => (
        <div key={t.requestId} style={{ minWidth: 260, padding: "10px 14px", borderRadius: 12 }}>
          <div>{t.status === "done" ? `已导出 ${t.label}${t.pageCount ? ` · ${t.pageCount} 页` : ""}` : t.status === "cancelled" ? "已取消导出" : t.status === "failed" ? (t.message ?? "导出失败") : `正在导出 ${t.label} · ${t.percent}%`}</div>
          {t.status === "running" ? <div style={{ display: "flex", gap: 8 }}><progress value={t.percent} max={100} style={{ flex: 1 }} /><button type="button" onClick={() => void cancelNativeExportTask(t.requestId)}>取消</button></div> : null}
          {t.status === "done" ? <div>{t.targetPath ? <button type="button" onClick={() => void openPath(t.targetPath!).catch(() => toast("无法打开文件"))}>打开</button> : null}{t.targetPath ? <button type="button" onClick={() => void reveal(t.targetPath!)}>在文件夹中显示</button> : null}{t.imageCount && t.assetsDir ? <span>含 {t.imageCount} 张图片</span> : null}{t.warnings.length ? <div>{t.warnings.join("；")}</div> : null}<button type="button" onClick={() => removeNativeExportTask(t.requestId)}>关闭</button>{t.warnings.length ? <button type="button" onClick={() => window.alert(t.warnings.join("\n"))}>查看提示</button> : null}</div> : t.status !== "running" ? <button type="button" onClick={() => removeNativeExportTask(t.requestId)}>关闭</button> : null}
        </div>
      ))}
    </div>
  );
}
