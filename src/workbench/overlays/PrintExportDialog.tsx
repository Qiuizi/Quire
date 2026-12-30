import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { AdapterRuntime } from "../../viewers/adapter";
import { ipcM2 } from "../../services/ipcM2";
import { ipcM3, onTaskProgress } from "../../services/ipcM3";
import { isTauri, pickSavePath } from "../../services/system";
import { baseFileName } from "../../services/exportNaming";
import type { PdfExportOptions, PrintExportPrepareResult, PrintThumbnail } from "../../services/contractM3";
import type { OfficeLocation } from "../../lib/officePosition";
import { createNativeExportTask as createExportTask, updateNativeExportTask as updateExportTask } from "../../stores/nativePdfTaskStore";
import { toast } from "../../stores/notificationStore";
import { loadDocxBlocksForExport, loadXlsxExportSheets } from "../../export/pdf/exportSources";
import { docxBlocksToHtml } from "../../export/pdf/docxExportHtml";
import { sheetsToHtml, csvToSheet } from "../../export/pdf/sheetExportHtml";
import { defaultPrintTargetPath, exportProgressPercent, normalizePdfTarget, printFailureMessage } from "./printDialogModel";
import { errorMessage } from "../../services/errors";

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
  const isSheetLike = kind === "xlsx" || kind === "csv";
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
  const [previewPercent, setPreviewPercent] = useState(0);
  const [exportPercent, setExportPercent] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [thumbs, setThumbs] = useState<Array<PrintThumbnail & { url: string }>>([]);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [targetPath, setTargetPath] = useState(() => defaultPrintTargetPath(adapter.handle.path));
  const timerRef = useRef<number | null>(null);
  const previewRidRef = useRef<string | null>(null);
  const exportRidRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const isDocxLike = kind === "docx" || kind === "xlsx" || kind === "csv";

  const options = (): PdfExportOptions => ({
    range: rangeKind === "current"
      ? { kind: "current", currentPage: 1 }
      : rangeKind === "pages"
        ? { kind: "pages", pages: rangeText }
        : { kind: "all" },
    paperSize: paper, orientation,
    margins: marginMode === "source" && kind === "docx" ? "source" : { topMm: 20, bottomMm: 20, leftMm: 20, rightMm: 20 },
    includeAnnotations, fitPdfToPaper: fitPdf,
  });

  useEffect(() => {
    let off: (() => void) | undefined;
    let alive = true;
    void onTaskProgress((p) => {
      if (!p?.requestId) return;
      const pct = exportProgressPercent(p.phase, p.done, p.total);
      if (p.requestId === previewRidRef.current) setPreviewPercent((old) => Math.max(old, pct));
      if (p.requestId === exportRidRef.current) setExportPercent((old) => Math.max(old, pct));
    }).then((un) => { if (alive) off = un; else un(); }).catch(() => undefined);
    return () => { alive = false; off?.(); };
  }, []);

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
        throw new Error(`DOCX 渲染失败：${errorMessage(e)}`);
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
        throw new Error(`XLSX 渲染失败：${errorMessage(e)}`);
      }
    }
    if (kind === "csv") {
      try {
        const f = await ipcM2.readTextForEdit(adapter.handle.docId, adapter.handle.rev);
        return sheetsToHtml(title, [csvToSheet(title, f.text)]);
      } catch (e) {
        throw new Error(`CSV 读取失败：${errorMessage(e)}`);
      }
    }
    return null;
  };

  const schedulePreview = (exportId: string) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(async () => {
      const rid = `preview-${Date.now()}`;
      previewRidRef.current = rid;
      setPreviewBusy(true);
      setPreviewUnavailable(false);
      setPreviewPercent(0);
      setThumbs([]);
      try {
        const res = await ipcM3.printExportPreview(exportId, options(), rid);
        if (!res?.previewPath) throw new Error("缺少预览文件路径");
        // Tauri asset 协议：scope 仅放行 $APPDATA/cache/pdf-export/**，走 convertFileSrc 读取后端导出的预览 PDF。
        const url = `${convertFileSrc(res.previewPath)}?t=${Date.now()}`;
        setPreviewUrl(url);
        setPageCount(res.pageCount);
        setCurrentPage(1);
        setPreviewPercent(100);
        // Real page thumbnails rendered from the preview PDF by the backend.
        try {
          const tl = await ipcM3.printExportThumbnails(exportId, 24);
          const bust = Date.now();
          setThumbs(tl.map((t) => ({ ...t, url: `${convertFileSrc(t.path)}?t=${bust}` })));
        } catch { setThumbs([]); }
      } catch (e) {
        setPreviewUrl(null);
        setPreviewUnavailable(true);
        setError(`预览生成失败：${errorMessage(e)}`);
      } finally {
        previewRidRef.current = null;
        setPreviewBusy(false);
      }
    }, 300);
  };

  const prepare = async () => {
    if (!isTauri) { setError("浏览器预览模式不支持内置导出"); return; }
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setError("");
    setPrepared(null);
    setPreviewUrl(null);
    setPreviewUnavailable(false);
    setThumbs([]);
    setPageCount(null);
    setPreviewPercent(0);
    try {
      const html = await generateHtml();
      const p = await ipcM3.printExportPrepare(adapter.handle.docId, adapter.handle.rev, html, null);
      setPrepared(p);
      if (p.pageCount != null) setPageCount(p.pageCount);
      schedulePreview(p.exportId);
    } catch (e) {
      const generic = pdfExportErrorMessage(e);
      const msg = e instanceof Error && e.message
        ? e.message
        : generic !== "导出失败"
          ? generic
          : errorMessage(e);
      setError(msg);
    }
  };

  useEffect(() => { void prepare(); return () => { if (timerRef.current) window.clearTimeout(timerRef.current); }; }, []);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    // XLSX/CSV HTML depends on which sheet(s) were chosen; regenerate the prepared export first.
    if (isSheetLike && (rangeKind === "all" || rangeKind === "current")) void prepare();
  }, [rangeKind]);
  useEffect(() => { if (prepared) schedulePreview(prepared.exportId); }, [rangeKind, rangeText, paper, orientation, marginMode, includeAnnotations, fitPdf]);

  const chooseTarget = async () => {
    const p = await pickSavePath(`${baseFileName(adapter.handle.path).replace(/\.[^.]+$/, "")}-导出.pdf`, [{ name: "PDF", extensions: ["pdf"] }]);
    if (p) setTargetPath(p);
  };

  const doExport = async () => {
    if (!prepared || exporting) return;
    const target = normalizePdfTarget(targetPath);
    if (!target) { setError("请填写保存路径"); return; }
    if (target !== targetPath.trim()) setTargetPath(target);
    setError("");
    setExporting(true);
    setExportPercent(0);
    const rid = createExportTask(target.split(/[\\/]/).pop() ?? "PDF");
    exportRidRef.current = rid;
    updateExportTask(rid, { percent: 15 });
    try {
      const res = await ipcM3.printExportPdf(adapter.handle.docId, adapter.handle.rev, target, false, options(), rid, prepared.exportId);
      updateExportTask(rid, { percent: 100, status: "done", targetPath: res.targetPath, pageCount: res.pageCount, warnings: res.warnings ?? [] });
      toast(`已导出 PDF：${res.targetPath.split(/[\\/]/).pop() ?? res.targetPath}（${res.pageCount} 页）`);
      onClose();
    } catch (e) {
      const err = e as { code?: string };
      if (err?.code === "TARGET_EXISTS" && window.confirm("文件已存在，覆盖吗？")) {
        try {
          const res = await ipcM3.printExportPdf(adapter.handle.docId, adapter.handle.rev, target, true, options(), rid, prepared.exportId);
          updateExportTask(rid, { percent: 100, status: "done", targetPath: res.targetPath, pageCount: res.pageCount, warnings: res.warnings ?? [] });
          toast(`已导出 PDF：${res.targetPath.split(/[\\/]/).pop() ?? res.targetPath}（${res.pageCount} 页）`);
          onClose();
          return;
        } catch (e2) {
          const msg = pdfExportErrorMessage(e2);
          updateExportTask(rid, { status: "failed", message: msg });
          setError(msg);
        }
      } else if (err?.code === "RENDER_CANCELLED") updateExportTask(rid, { status: "cancelled" });
      else {
        const msg = pdfExportErrorMessage(e);
        updateExportTask(rid, { status: "failed", message: msg });
        setError(msg);
      }
      toast(pdfExportErrorMessage(e));
    } finally {
      exportRidRef.current = null;
      setExporting(false);
    }
  };

  const doPrint = async () => {
    if (!prepared || !previewUrl || printing) return;
    setError("");
    setPrinting(true);
    try {
      await ipcM3.printExportPrint(prepared.exportId);
    } catch (e) {
      const msg = printFailureMessage(e);
      setError(msg);
      toast(msg);
    } finally {
      setPrinting(false);
    }
  };

  const totalPages = pageCount ?? prepared?.pageCount ?? 0;
  const iframeSrc = previewUrl ? `${previewUrl}#page=${currentPage}` : null;

  if (isPptxExportUnsupported(kind)) return null;
  return (
    <div className="wb-dialog-overlay" role="dialog" aria-modal="true" aria-label="打印预览与导出 PDF">
      <div className="wb-dialog m3-print-dialog">
        <header className="m3-print-head">
          <div>
            <h3>打印预览与导出 PDF</h3>
            <span className="m3-print-subtitle" title={adapter.handle.path}>{baseFileName(adapter.handle.path)}</span>
          </div>
          <button type="button" className="m3-print-close" aria-label="关闭打印对话框" onClick={onClose}>×</button>
        </header>
        <div className="m3-print-body">
          <aside className="m3-print-side">
            <label>导出范围
              <select value={rangeKind} onChange={(e) => {
                const next = e.target.value as typeof rangeKind;
                setRangeKind(next);
                if (isSheetLike && (next === "pages" || next === "sheets")) setRangeKind("all");
              }}>
                {isSheetLike ? (
                  <>
                    <option value="all">全部工作表</option>
                    <option value="current">当前工作表</option>
                  </>
                ) : (
                  <>
                    <option value="all">全部</option>
                    <option value="current">当前页</option>
                    <option value="pages">页码范围</option>
                  </>
                )}
              </select>
            </label>
            {rangeKind === "pages" ? <><input value={rangeText} placeholder="如 2-5, 8" onChange={(e) => setRangeText(e.target.value)} /><small className="m3-link-error">页码范围无效或超出页数</small></> : null}
            <label>纸张<select value={paper} onChange={(e) => setPaper(e.target.value as typeof paper)}>{["a3", "a4", "a5", "b5", "letter", "legal"].map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}</select></label>
            <label>方向<select value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)}><option value="portrait">纵向</option><option value="landscape">横向</option></select></label>
            <label>页边距<select value={marginMode} onChange={(e) => setMarginMode(e.target.value as typeof marginMode)}><option value="20">20 mm</option>{kind === "docx" ? <option value="source">沿用文档页边距</option> : null}</select></label>
            <label className="m3-print-check"><input type="checkbox" checked={includeAnnotations} onChange={(e) => setIncludeAnnotations(e.target.checked)} /> 包含批注与高亮</label>
            {kind === "pdf" ? <label className="m3-print-check"><input type="checkbox" checked={fitPdf} onChange={(e) => setFitPdf(e.target.checked)} /> 缩放到纸张</label> : null}
            <details><summary>缩放 / 背景 / 页眉页脚</summary><div>缩放 100% · 打印背景 · 页眉页脚默认关闭</div></details>
            {isDocxLike ? <div className="m3-print-note">分页由 Quire 的导出排版生成，可能与原软件中的分页不同。</div> : null}
            {error ? <div className="m3-link-error" role="alert">{error}</div> : null}
          </aside>
          <main className="m3-print-main">
            <div className="m3-print-preview">
              {iframeSrc && !previewUnavailable ? (
                <iframe className="m3-print-iframe" title="PDF 打印预览" src={iframeSrc} />
              ) : (
                <div className="m3-print-page">
                  {previewUnavailable ? "预览暂不可用" : previewBusy || prepared ? `正在生成预览… ${previewPercent}%` : "正在准备预览…"}
                </div>
              )}
              {(previewBusy || (previewPercent > 0 && previewPercent < 100)) ? (
                <div className="m3-print-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={previewPercent}>
                  <div className="m3-print-progress-track"><div className="m3-print-progress-fill" style={{ width: `${previewPercent}%` }} /></div>
                  <span>{previewPercent}%</span>
                </div>
              ) : null}
            </div>
            <div className="m3-print-strip">
              <div className="m3-print-thumbs" aria-label="真实页面缩略图">
                {thumbs.length > 0 ? thumbs.map((t) => (
                  <button key={t.page} type="button" className={`m3-print-thumb${currentPage === t.page ? " is-active" : ""}`} title={`第 ${t.page} 页`} onClick={() => setCurrentPage(t.page)}>
                    <img src={t.url} alt={`第 ${t.page} 页缩略图`} draggable={false} />
                    <span>{t.page}</span>
                  </button>
                )) : Array.from({ length: Math.min(totalPages, 12) }, (_, i) => (
                  <span key={i} className="m3-print-thumb is-placeholder">{i + 1}</span>
                ))}
                {totalPages > Math.max(thumbs.length, 12) ? <span className="m3-print-thumb-more">共 {totalPages} 页</span> : null}
              </div>
            </div>
            <div className="m3-print-actions">
              <button type="button" className="m3-print-run-btn" disabled={!prepared || !previewUrl || printing} onClick={() => void doPrint()}>{printing ? "正在调用打印…" : "打印"}</button>
              <span className="m3-print-pageinfo">{totalPages > 0 ? `共 ${totalPages} 页` : "页数计算中…"}</span>
              {exporting ? <span className="m3-print-export-progress">导出中 {exportPercent}%</span> : null}
            </div>
            <div className="m3-print-savebar">
              <label htmlFor="m3-print-target">保存到</label>
              <input id="m3-print-target" className="m3-print-target" value={targetPath} onChange={(e) => setTargetPath(e.target.value)} placeholder="选择 PDF 保存路径" />
              <button type="button" onClick={() => void chooseTarget()}>选择…</button>
            </div>
            <footer className="m3-print-footer">
              <button type="button" onClick={onClose}>关闭</button>
              <button type="button" onClick={() => void prepare()}>刷新预览</button>
              <button type="button" className="m3-btn-primary" disabled={!prepared || exporting} onClick={() => void doExport()}>{exporting ? `导出中 ${exportPercent}%` : "导出 PDF…"}</button>
            </footer>
          </main>
        </div>
      </div>
    </div>
  );
}
