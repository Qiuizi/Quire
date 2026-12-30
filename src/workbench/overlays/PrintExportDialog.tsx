import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { AdapterRuntime } from "../../viewers/adapter";
import { ipcM3 } from "../../services/ipcM3";
import { isTauri, pickSavePath } from "../../services/system";
import { baseFileName } from "../../services/exportNaming";
import type { PdfExportOptions, PrintExportPrepareResult } from "../../services/contractM3";
import { createNativeExportTask as createExportTask, updateNativeExportTask as updateExportTask } from "../../stores/nativePdfTaskStore";
import { toast } from "../../stores/notificationStore";
import { ipcM2 } from "../../services/ipcM2";
import { loadDocxBlocksForExport, loadXlsxExportSheets } from "../../export/pdf/exportSources";
import { docxBlocksToHtml } from "../../export/pdf/docxExportHtml";
import { sheetsToHtml, csvToSheet } from "../../export/pdf/sheetExportHtml";
import type { OfficeLocation } from "../../lib/officePosition";

export function pdfExportErrorMessage(e: unknown): string {
  const err = e as { code?: string; details?: { reason?: string } };
  if (err?.code === "INVALID_ARGUMENT" && err.details?.reason === "invalidPageRange") return "页码范围无效或超出页数";
  if (err?.code === "RENDER_CANCELLED") return "已取消导出";
  if (err?.code === "RENDER_TIMEOUT") return "导出超时，请缩小范围后重试";
  if (err?.code === "UNSUPPORTED_FORMAT" && err.details?.reason === "encrypted") return "加密 PDF 暂不支持导出";
  if (err?.code === "TARGET_EXISTS") return "已有同名文件";
  return "导出失败";
}
export function isPptxExportUnsupported(kind: string): boolean { return kind === "pptx"; }

export default function PrintExportDialog({ adapter, title, onClose }: { adapter: AdapterRuntime; title: string; onClose: () => void }) {
  const kind = adapter.kind;
  const [prepared, setPrepared] = useState<PrintExportPrepareResult | null>(null);
  const [error, setError] = useState("");
  const [rangeKind, setRangeKind] = useState<"all" | "current" | "pages" | "sheets">("all");
  const [rangeText, setRangeText] = useState("");
  const [paper, setPaper] = useState<NonNullable<PdfExportOptions["paperSize"]>>("a4");
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [marginMode, setMarginMode] = useState<"20" | "source">("20");
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [fitPdf, setFitPdf] = useState(false);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const timerRef = useRef<number | null>(null);
  const isDocxLike = kind === "docx" || kind === "xlsx" || kind === "csv" ;

  const options = (): PdfExportOptions => ({
    range: rangeKind === "current" ? { kind: "current", currentPage: 1 } : rangeKind === "pages" ? { kind: "pages", pages: rangeText } : { kind: "all" },
    paperSize: paper, orientation,
    margins: marginMode === "source" && kind === "docx" ? "source" : { topMm: 20, bottomMm: 20, leftMm: 20, rightMm: 20 },
    includeAnnotations, fitPdfToPaper: fitPdf,
  });

  const currentSheetName = (): string | null => {
    const loc = (adapter as unknown as { getLastLocation?: () => OfficeLocation | null }).getLastLocation?.();
    return loc && loc.kind === "xlsx" ? loc.sheet : null;
  };

  const generateHtml = async (): Promise<string | null> => {
    if (!isDocxLike) return null;
    if (kind === "docx") {
      try {
        const blocks = await loadDocxBlocksForExport(adapter.handle.docId, adapter.handle.rev, adapter.handle.tabId);
        if (!blocks.length) throw new Error("DOCX 未返回可渲染内容");
        return docxBlocksToHtml(title, blocks, includeAnnotations);
      } catch (e) {
        throw new Error(`DOCX 渲染失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (kind === "xlsx") {
      try {
        const sheets = await loadXlsxExportSheets(adapter.handle.docId, adapter.handle.rev, {
          allSheets: rangeKind !== "current",
          currentSheetName: currentSheetName(),
        });
        if (!sheets.length) throw new Error("XLSX 未返回工作表数据");
        return sheetsToHtml(title, sheets);
      } catch (e) {
        throw new Error(`XLSX 渲染失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (kind === "csv") {
      try {
        const f = await ipcM2.readTextForEdit(adapter.handle.docId, adapter.handle.rev);
        return sheetsToHtml(title, [csvToSheet(title, f.text)]);
      } catch (e) {
        throw new Error(`CSV 读取失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return null;
  };

  const prepare = async () => {
    if (!isTauri) { setError("浏览器预览模式不支持内置导出"); return; }
    setError("");
    try {
      const html = await generateHtml();
      const p = await ipcM3.printExportPrepare(adapter.handle.docId, adapter.handle.rev, html, rangeKind === "sheets" ? [0] : null);
      setPrepared(p);
      schedulePreview(p.exportId);
    } catch (e) { setError(e instanceof Error && e.message ? e.message : pdfExportErrorMessage(e)); }
  };
  const schedulePreview = (exportId: string) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(async () => {
      const rid = `preview-${Date.now()}`;
      setPreviewBusy(true);
      setPreviewUnavailable(false);
      try {
        const res = await ipcM3.printExportPreview(exportId, options(), rid);
        if (!res?.previewPath) throw new Error("缺少预览文件路径");
        // Tauri asset 协议：scope 仅放行 $APPDATA/cache/pdf-export/**，走 convertFileSrc 读取后端导出的预览 PDF。
        const url = `${convertFileSrc(res.previewPath)}?t=${Date.now()}`;
        setPreviewUrl(url);
      } catch {
        setPreviewUrl(null);
        setPreviewUnavailable(true);
      } finally { setPreviewBusy(false); }
    }, 300);
  };
  useEffect(() => { void prepare(); return () => { if (timerRef.current) window.clearTimeout(timerRef.current); }; }, []);
  useEffect(() => { if (prepared) schedulePreview(prepared.exportId); }, [rangeKind, rangeText, paper, orientation, marginMode, includeAnnotations, fitPdf]);

  const doExport = async () => {
    if (!prepared) return;
    const target = await pickSavePath(`${baseFileName(adapter.handle.path).replace(/\.[^.]+$/, "")}-导出.pdf`, [{ name: "PDF", extensions: ["pdf"] }]);
    if (!target) return;
    const rid = createExportTask(target.split(/[\\/]/).pop() ?? "PDF");
    updateExportTask(rid, { percent: 15 });
    try {
      const res = await ipcM3.printExportPdf(adapter.handle.docId, adapter.handle.rev, target, false, options(), rid, prepared.exportId);
      updateExportTask(rid, { percent: 100, status: "done", targetPath: res.targetPath, pageCount: res.pageCount, warnings: res.warnings ?? [] });
      onClose();
    } catch (e) {
      const err = e as { code?: string };
      if (err?.code === "TARGET_EXISTS" && window.confirm("文件已存在，覆盖吗？")) {
        try { const res = await ipcM3.printExportPdf(adapter.handle.docId, adapter.handle.rev, target, true, options(), rid, prepared.exportId); updateExportTask(rid, { percent: 100, status: "done", targetPath: res.targetPath, pageCount: res.pageCount, warnings: res.warnings ?? [] }); onClose(); return; }
        catch (e2) { updateExportTask(rid, { status: "failed", message: pdfExportErrorMessage(e2) }); }
      } else if (err?.code === "RENDER_CANCELLED") updateExportTask(rid, { status: "cancelled" });
      else updateExportTask(rid, { status: "failed", message: pdfExportErrorMessage(e) });
      toast(pdfExportErrorMessage(e));
    }
  };

  if (isPptxExportUnsupported(kind)) return null;
  return (
    <div className="wb-dialog-overlay" role="dialog" aria-label="打印预览与导出 PDF">
      <div className="wb-dialog m3-print-dialog" style={{ display: "flex", gap: 16, maxWidth: 880 }}>
        <div className="m3-print-preview" style={{ flex: 1, minWidth: 280 }}>
          {previewUrl && !previewUnavailable ? (
            <iframe className="m3-print-iframe" title="PDF 打印预览" src={previewUrl} />
          ) : (
            <div className="m3-print-page">{previewBusy ? "正在生成预览…" : previewUnavailable ? "预览暂不可用" : "正在准备预览…"}</div>
          )}
          <div className="m3-print-thumbs">{Array.from({ length: prepared?.pageCount ?? 0 }, (_, i) => <span key={i}>{i + 1}</span>)}</div>
        </div>
        <div style={{ width: 360, display: "flex", flexDirection: "column", gap: 8 }}>
          <label>导出范围<select value={rangeKind} onChange={(e) => setRangeKind(e.target.value as typeof rangeKind)}>
            <option value="all">全部</option><option value="current">当前页</option><option value="pages">页码范围</option>
            {(kind === "xlsx" || kind === "csv" ) ? <option value="sheets">选中的工作表</option> : null}
          </select></label>
          {rangeKind === "pages" ? <><input value={rangeText} placeholder="如 2-5, 8" onChange={(e) => setRangeText(e.target.value)} /><small className="m3-link-error">页码范围无效或超出页数</small></> : null}
          <label>纸张<select value={paper} onChange={(e) => setPaper(e.target.value as typeof paper)}>{["a3","a4","a5","b5","letter","legal"].map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}</select></label>
          <label>方向<select value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)}><option value="portrait">纵向</option><option value="landscape">横向</option></select></label>
          <label>页边距<select value={marginMode} onChange={(e) => setMarginMode(e.target.value as typeof marginMode)}><option value="20">20 mm</option>{kind === "docx" ? <option value="source">沿用文档页边距</option> : null}</select></label>
          <label><input type="checkbox" checked={includeAnnotations} onChange={(e) => setIncludeAnnotations(e.target.checked)} /> 包含批注与高亮</label>
          {kind === "pdf" ? <label><input type="checkbox" checked={fitPdf} onChange={(e) => setFitPdf(e.target.checked)} /> 缩放到纸张</label> : null}
          <details><summary>缩放 / 背景 / 页眉页脚</summary><div>缩放 100% · 打印背景 · 页眉页脚默认关闭</div></details>
          {error ? <div className="m3-link-error" role="alert">{error}</div> : null}
          {isDocxLike ? <div className="m3-print-note" style={{ fontSize: 11, opacity: .7 }}>分页由 Quire 的导出排版生成，可能与原软件中的分页不同。</div> : null}
          <div className="wb-dialog-buttons">
            <button type="button" onClick={onClose}>关闭</button>
            {isDocxLike ? <button type="button" onClick={() => { void prepare(); }}>刷新预览</button> : null}
            <button type="button" className="m3-btn-primary" disabled={!prepared} onClick={() => void doExport()}>导出 PDF…</button>
          </div>
        </div>
      </div>
    </div>
  );
}


