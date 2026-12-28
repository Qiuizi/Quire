//! M3-A PDF annotation export task state (inspect gate, progress, cancel, skipped list, Markdown fallback).
import { createStore } from "../lib/store";
import { isTauri } from "../services/env";
import { ipcM3, onTaskProgress } from "../services/ipcM3";
import type { PdfAnnotationsInspect, PdfAnnotWriteResult, TaskProgressEvent } from "../services/contractM3";

export type ExportPhase = "idle" | "inspecting" | "exporting" | "done" | "partial" | "failed" | "cancelled";

export interface ExportTaskState {
  phase: ExportPhase;
  requestId: string | null;
  docId: number | null;
  rev: number | null;
  targetPath: string | null;
  progress: { phase: string; done: number; total: number };
  result: PdfAnnotWriteResult | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const INITIAL: ExportTaskState = {
  phase: "idle",
  requestId: null,
  docId: null,
  rev: null,
  targetPath: null,
  progress: { phase: "", done: 0, total: 0 },
  result: null,
  errorCode: null,
  errorMessage: null,
};

const store = createStore<ExportTaskState>(
  "quire.exportTask.v1",
  () => INITIAL,
  () => INITIAL,
  { persist: false },
);

let unlisten: (() => void) | null = null;
let seq = 0;

export function newExportRequestId(): string {
  seq += 1;
  return `pdf-export-${Date.now().toString(36)}-${seq}`;
}

/** Gate: never export encrypted PDFs or when backend reports exportAllowed=false. */
export function exportGate(inspect: PdfAnnotationsInspect): { allowed: boolean; reason: string | null } {
  if (inspect.encrypted) return { allowed: false, reason: "加密 PDF 暂不支持批注写回" };
  if (!inspect.exportAllowed) return { allowed: false, reason: inspect.reason ?? "当前 PDF 不支持导出批注" };
  return { allowed: true, reason: inspect.reason };
}

export function canOverwritePdfAnnotations(inspect: PdfAnnotationsInspect): never {
  void inspect;
  throw new Error("D4: PDF 批注只能导出为新文件");
}

export function useExportTask(): ExportTaskState {
  return store.use();
}

export function getExportTask(): ExportTaskState {
  return store.get();
}

export function setExportTask(patch: Partial<ExportTaskState>): void {
  store.set({ ...store.get(), ...patch });
}

/** Pure reducer for progress events; irrelevant requestIds return the same state. */
export function applyTaskProgress(state: ExportTaskState, ev: TaskProgressEvent): ExportTaskState {
  if (!state.requestId || state.phase !== "exporting" || ev.requestId !== state.requestId) return state;
  return { ...state, progress: { phase: ev.phase, done: Math.max(0, ev.done), total: Math.max(0, ev.total) } };
}

export function progressPercent(state: Pick<ExportTaskState, "progress">): number | null {
  if (state.progress.total <= 0) return null;
  return Math.min(100, Math.round((state.progress.done / state.progress.total) * 100));
}

export function resetExportTask(): void {
  stopListening();
  store.set({ ...INITIAL });
}

function stopListening(): void {
  if (unlisten) {
    try { unlisten(); } catch { /* ignore */ }
    unlisten = null;
  }
}

async function listenProgress(requestId: string): Promise<void> {
  stopListening();
  if (!isTauri) return;
  try {
    unlisten = await onTaskProgress((ev) => {
      if (ev.requestId !== requestId) return;
      store.set(applyTaskProgress(store.get(), ev));
    });
  } catch { /* progress is best effort */ }
}

export async function inspectPdfAnnotations(docId: number, rev: number): Promise<PdfAnnotationsInspect> {
  setExportTask({ ...INITIAL, phase: "inspecting", docId, rev });
  try {
    const inspect = await ipcM3.pdfAnnotationsInspect(docId, rev);
    const gate = exportGate(inspect);
    if (!gate.allowed) {
      setExportTask({ phase: "idle", errorCode: "UNSUPPORTED_FORMAT", errorMessage: gate.reason, result: inspect as unknown as null });
    } else {
      setExportTask({ ...store.get(), phase: "idle", errorCode: null, errorMessage: null });
    }
    return inspect;
  } catch (e) {
    setExportTask({ ...store.get(), phase: "idle", errorCode: "INSPECT_FAILED", errorMessage: String(e) });
    throw e;
  }
}

export async function runPdfAnnotationExport(opts: {
  docId: number;
  rev: number;
  targetPath: string;
  ids?: string[] | null;
  overwriteExisting?: boolean;
  requestId?: string;
}): Promise<PdfAnnotWriteResult> {
  const requestId = opts.requestId ?? newExportRequestId();
  setExportTask({
    ...INITIAL,
    phase: "exporting",
    requestId,
    docId: opts.docId,
    rev: opts.rev,
    targetPath: opts.targetPath,
  });
  await listenProgress(requestId);
  try {
    const result = await ipcM3.pdfAnnotationsExport(
      opts.docId, opts.rev, opts.targetPath, opts.ids ?? null, opts.overwriteExisting ?? false, requestId,
    );
    const partial = result.skipped.length > 0 || result.warnings.length > 0;
    setExportTask({ ...store.get(), phase: partial ? "partial" : "done", result });
    return result;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    const code = typeof err?.code === "string" ? err.code : "SAVE_FAILED";
    const cancelled = code === "RENDER_CANCELLED" || code === "CANCELLED";
    setExportTask({
      ...store.get(),
      phase: cancelled ? "cancelled" : "failed",
      errorCode: cancelled ? null : code,
      errorMessage: err?.message ?? String(e),
    });
    throw e;
  } finally {
    stopListening();
  }
}

export async function cancelPdfAnnotationExport(): Promise<boolean> {
  const cur = store.get();
  if (cur.phase !== "exporting" || !cur.requestId) return false;
  setExportTask({ ...cur, phase: "cancelled" });
  if (!isTauri) return true;
  const res = await ipcM3.pdfAnnotationsExportCancel(cur.requestId);
  return res.cancelled;
}

export function errorMessageForPdfExport(code: string | null, fallback = "导出失败，请重试"): string {
  switch (code) {
    case "PDF_SIGNED": return "此 PDF 含数字签名，只能导出为新文件，无法覆盖原件";
    case "PDF_ANNOTATION_VALIDATION_FAILED": return "导出校验未通过，未生成目标文件";
    case "UNSUPPORTED_FORMAT": return "加密 PDF 暂不支持批注写回";
    case "TARGET_EXISTS": return "目标文件已存在，是否覆盖目标新文件？";
    case "DISK_FULL": return "磁盘空间不足，未生成目标文件";
    case "SNAPSHOT_GONE": return "原文档快照已失效，请重新打开后再导出";
    case "PARSE_FAILED": return "PDF 解析失败，侧车批注已安全保留";
    default: return fallback;
  }
}