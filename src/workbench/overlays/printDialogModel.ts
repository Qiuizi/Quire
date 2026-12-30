/** Pure helpers for the print preview dialog (layout-independent, unit-tested). */
import { errorMessage } from "../../services/errors";

export function printFailureMessage(e: unknown): string {
  const rec = e as { code?: string; message?: unknown; error?: unknown; reason?: unknown } | null;
  if (rec?.code === "NOT_FOUND") return "预览尚未生成，请稍候再打印";
  if (rec && typeof rec === "object") {
    const hasDetail = [rec.message, rec.error, rec.reason].some((v) => typeof v === "string" && v.trim());
    if (!hasDetail) return "无法调用系统打印";
  }
  if (e == null || (typeof e === "string" && !e.trim())) return "无法调用系统打印";
  const detail = errorMessage(e);
  if (!detail || detail === "操作失败" || detail === "导出失败" || detail === "无法读取文件") return "无法调用系统打印";
  return `无法调用系统打印：${detail}`;
}

export function defaultPrintTargetPath(sourcePath: string): string {
  const slash = Math.max(sourcePath.lastIndexOf("\\"), sourcePath.lastIndexOf("/"));
  const dir = slash >= 0 ? sourcePath.slice(0, slash + 1) : "";
  const name = slash >= 0 ? sourcePath.slice(slash + 1) : sourcePath;
  const base = name.replace(/\.[^.]+$/, "") || "文档";
  return `${dir}${base}-导出.pdf`;
}

const PHASE_WEIGHTS: Array<{ phase: string; start: number; end: number }> = [
  { phase: "prepare", start: 0, end: 10 },
  { phase: "render", start: 10, end: 60 },
  { phase: "slice", start: 60, end: 75 },
  { phase: "pdf", start: 75, end: 95 },
  { phase: "verify", start: 95, end: 100 },
];

/** Map backend task-progress phases (prepare/render/slice/pdf/verify) to a 0-100 percentage. */
export function exportProgressPercent(phase: string, done: number, total: number): number {
  const hit = PHASE_WEIGHTS.find((p) => p.phase === phase);
  if (!hit) return 0;
  const ratio = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
  return Math.round(hit.start + (hit.end - hit.start) * ratio);
}

/** Keep an explicit target path valid for PDF export. */
export function normalizePdfTarget(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  return /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`;
}
