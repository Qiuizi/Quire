import { useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { ipcV040 } from "../../services/ipcV040";
import { pickSavePath, isTauri } from "../../services/system";
import { defaultMarkdownExportName, markdownSupportText, markdownWarningText, markdownExportErrorText, type MarkdownImageMode } from "../../export/markdownExport";
import { createNativeExportTask, updateNativeExportTask } from "../../stores/nativePdfTaskStore";
import { toast } from "../../stores/notificationStore";
import { defaultMarkdownExcerptName } from "../../services/exportNaming";

export default function MarkdownExportDialog({ adapter, onClose }: { adapter: AdapterRuntime; onClose: () => void }) {
  const [mode, setMode] = useState<MarkdownImageMode>("assets");
  const [includeAnnotations, setIncludeAnnotations] = useState(false);
  const [targetPath, setTargetPath] = useState(() => `${adapter.handle.path.replace(/[\\/][^\\/]+$/, "")}\\${defaultMarkdownExportName(adapter.handle.path)}`);
  const [error, setError] = useState("");
  const run = async () => {
    if (!isTauri) { setError("浏览器预览模式不支持导出"); return; }
    if (!targetPath.trim()) { setError("请选择保存位置"); return; }
    let target = targetPath;
    if (!/\.md$/i.test(target)) target = `${target}.md`;
    const requestId = createNativeExportTask(target.split(/[\\/]/).pop() || "Markdown");
    updateNativeExportTask(requestId, { percent: 20 });
    const call = async (overwrite: boolean) => {
      const res = await ipcV040.documentExportMarkdown(adapter.handle.docId, adapter.handle.rev, target, overwrite, mode, includeAnnotations, requestId);
      const warnings = res.warnings.map(markdownWarningText);
      updateNativeExportTask(requestId, { percent: 100, status: "done", targetPath: res.targetPath, assetsDir: res.assetsDir, imageCount: res.imageCount, includeAnnotations, warnings });
      if (warnings.length) toast(warnings.join("；"));
      onClose();
    };
    try { await call(false); }
    catch (e) {
      const err = e as { code?: string };
      if (err?.code === "TARGET_EXISTS" && window.confirm("目标文件或资源目录已存在，是否覆盖？")) {
        try { await call(true); } catch (e2) { const msg = markdownExportErrorText(e2); updateNativeExportTask(requestId, { status: "failed", message: msg }); setError(msg); }
      } else {
        const msg = markdownExportErrorText(e);
        updateNativeExportTask(requestId, { status: err?.code === "RENDER_CANCELLED" ? "cancelled" : "failed", message: msg });
        setError(msg);
      }
    }
  };
  return (
    <div className="wb-dialog-overlay" role="dialog" aria-label="导出为 Markdown">
      <div className="wb-dialog m3-md-export-dialog" style={{ maxWidth: 460 }}>
        <h3>导出为 Markdown</h3>
        <fieldset><legend>图片处理</legend>
          <label><input type="radio" name="md-image-mode" checked={mode === "assets"} onChange={() => setMode("assets")} /> 导出到旁边的 &lt;名称&gt;_assets 文件夹</label>
          <label><input type="radio" name="md-image-mode" checked={mode === "embedded"} onChange={() => setMode("embedded")} /> 内嵌 base64</label>
          <label><input type="radio" name="md-image-mode" checked={mode === "none"} onChange={() => setMode("none")} /> 不导出图片</label>
        </fieldset>
        <label><input type="checkbox" checked={includeAnnotations} onChange={(e) => setIncludeAnnotations(e.target.checked)} /> 附带批注</label>
        <label>保存位置与文件名<input value={targetPath} onChange={(e) => setTargetPath(e.target.value)} /></label>
        <button type="button" onClick={async () => { const p = await pickSavePath(defaultMarkdownExportName(adapter.handle.path), [{ name: "Markdown", extensions: ["md"] }]); if (p) setTargetPath(p); }}>选择…</button>
        <p className="m3-md-support" style={{ fontSize: 12, opacity: .75 }}>{markdownSupportText(adapter.kind)}</p>
        {error ? <div className="m3-link-error" role="alert">{error}</div> : null}
        <div className="wb-dialog-buttons"><button type="button" onClick={onClose}>取消</button><button type="button" className="m3-btn-primary" onClick={() => void run()}>导出</button></div>
      </div>
    </div>
  );
}
