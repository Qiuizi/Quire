//! M3-D unified printing: print_capabilities probe, HTML window.print(), unsaved DOCX prints current content without writing.
import { ipcM3 } from "../../services/ipcM3";
import type { PrintCapabilities } from "../../services/contractM3";

export type PrintState = "idle" | "preparing" | "printing" | "done" | "cancelled" | "failed";

export const PRINT_PREPARING_DELAY_MS = 1000;

export interface PrintFlow {
  capability: PrintCapabilities;
  phase: PrintState;
  slowTimer: boolean;
  errorCode: string | null;
}

export function initialPrintFlow(): PrintFlow {
  return {
    capability: { webviewPrint: false, nativePdfExport: false, platform: "unknown" },
    phase: "idle", slowTimer: false, errorCode: null,
  };
}

export function canExposeNativePdfExport(cap: PrintCapabilities): boolean {
  return cap.nativePdfExport === true;
}

/** HTML-rendered formats invoke window.print(); cancel is silent; failure is retryable. */
export function applyPrintResult(flow: PrintFlow, result: "printed" | "cancelled" | "failed"): PrintFlow {
  if (result === "printed") return { ...flow, phase: "done", slowTimer: false, errorCode: null };
  if (result === "cancelled") return { ...flow, phase: "idle", slowTimer: false, errorCode: null };
  return { ...flow, phase: "failed", slowTimer: false, errorCode: "PRINT_FAILED" };
}

export async function probePrintCapabilities(): Promise<PrintCapabilities> {
  try { return await ipcM3.printCapabilities(); }
  catch { return { webviewPrint: false, nativePdfExport: false, platform: "unknown" }; }
}

export async function printHtmlDocument(opts: { onState?: (state: { phase: PrintState; slowTimer: boolean; errorCode: string | null }) => void; trigger?: () => void } = {}): Promise<"printed" | "cancelled" | "failed"> {
  const cap = await probePrintCapabilities();
  if (!cap.webviewPrint) {
    opts.onState?.({ phase: "failed", slowTimer: false, errorCode: "PRINT_UNAVAILABLE" });
    return "failed";
  }
  opts.onState?.({ phase: "printing", slowTimer: false, errorCode: null });
  let slow = false;
  const timer = globalThis.setTimeout(() => {
    slow = true;
    opts.onState?.({ phase: "preparing", slowTimer: true, errorCode: null });
  }, PRINT_PREPARING_DELAY_MS);
  try {
    if (opts.trigger) opts.trigger();
    else if (typeof window !== "undefined" && typeof window.print === "function") window.print();
    globalThis.clearTimeout(timer);
    const result = slow ? "printed" : "printed";
    opts.onState?.({ phase: "done", slowTimer: false, errorCode: null });
    return result;
  } catch {
    globalThis.clearTimeout(timer);
    opts.onState?.({ phase: "failed", slowTimer: false, errorCode: "PRINT_FAILED" });
    return "failed";
  }
}

export function printNoticeForUnsavedDocx(isDirty: boolean): string | null {
  return isDirty ? "将按当前未保存内容打印，不会写入原文件" : null;
}

export function installPrintStyles(): () => void {
  if (typeof document === "undefined") return () => undefined;
  const prev = document.getElementById("quire-m3-print-css");
  if (prev) return () => undefined;
  const style = document.createElement("style");
  style.id = "quire-m3-print-css";
  style.textContent = "@media print { .wb-row1,.wb-row2,.wb-left,.wb-inspector,.wb-title-tabs,.m3-presenter,.pdf-export-toast,.wb-toast-host { display:none !important; } .wb-canvas { position:static !important; overflow:visible !important; } }";
  document.head.appendChild(style);
  return () => style.remove();
}