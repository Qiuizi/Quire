import type { AppErrorPayload, ErrorCode } from "./contract";

const CODES: ErrorCode[] = [
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FORMAT",
  "PARSE_FAILED",
  "RENDER_TIMEOUT",
  "BUDGET_EXCEEDED",
  "SNAPSHOT_GONE",
  "RENDER_CANCELLED",
  "IO_ERROR",
  "ENCODING_ERROR",
  "INVALID_ARGUMENT",
];

const RETRYABLE = new Set<ErrorCode>([
  "RENDER_TIMEOUT",
  "BUDGET_EXCEEDED",
  "SNAPSHOT_GONE",
  "IO_ERROR",
]);

function isCode(v: unknown): v is ErrorCode {
  return typeof v === "string" && (CODES as string[]).includes(v);
}

export function makeError(code: ErrorCode, message = "", details?: unknown): AppErrorPayload {
  return { code, message, retryable: RETRYABLE.has(code), ...(details !== undefined ? { details } : {}) };
}

export function toAppError(e: unknown): AppErrorPayload {
  if (e && typeof e === "object" && "code" in e) {
    const r = e as Record<string, unknown>;
    if (isCode(r.code)) {
      return {
        code: r.code,
        message: typeof r.message === "string" ? r.message : "",
        retryable: typeof r.retryable === "boolean" ? r.retryable : RETRYABLE.has(r.code),
        ...(r.details !== undefined ? { details: r.details } : {}),
      };
    }
  }
  if (e instanceof DOMException && e.name === "AbortError") {
    return makeError("RENDER_CANCELLED", "aborted");
  }
  // Legacy Rust command errors were "message（CODE）"; do not show raw JSON to users.
  if (typeof e === "string") {
    const m = e.match(/（([A-Z_]+)）/);
    if (m && isCode(m[1])) return makeError(m[1], e.replace(/（[A-Z_]+）$/, ""));
  }
  try {
    console.warn("[quire] unrecognized error", e);
  } catch {
    /* ignore */
  }
  return makeError("IO_ERROR", "");
}

/** Text version used by legacy settings / onboarding code paths. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  // Tauri command rejections may be plain AppError objects (including codes outside the legacy
  // ErrorCode union) — surface their real message instead of "[object Object]" / "操作失败".
  if (e && typeof e === "object") {
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
    const stack = (e as { error?: unknown }).error;
    if (typeof stack === "string" && stack.trim()) return stack.trim();
  }
  const a = toAppError(e);
  if (a.message) return a.message;
  return ERROR_UI[a.code]?.title || "操作失败";
}

export type ErrorPlacement = "inline" | "toast" | "dialog" | "silent" | "notice";

export interface ErrorUi {
  placement: ErrorPlacement;
  title: string;
  description: string;
  actions: string[];
}

export const ERROR_UI: Record<ErrorCode, ErrorUi> = {
  FILE_TOO_LARGE: {
    placement: "inline",
    title: "文件过大，无法打开",
    description: "该文件超过 512 MiB 的打开上限。",
    actions: ["返回书库", "在文件夹中显示"],
  },
  UNSUPPORTED_FORMAT: {
    placement: "inline",
    title: "暂不支持这种文件格式",
    description: "当前版本还不能阅读这种文件。",
    actions: ["返回书库", "在文件夹中显示"],
  },
  PARSE_FAILED: {
    placement: "inline",
    title: "无法读取此文件",
    description: "文件可能已损坏或不完整。",
    actions: ["重试", "返回书库"],
  },
  RENDER_TIMEOUT: {
    placement: "inline",
    title: "此页渲染超时",
    description: "页面内容较复杂，可以重试或降低缩放。",
    actions: ["重试此页", "适合宽度"],
  },
  BUDGET_EXCEEDED: {
    placement: "inline",
    title: "内存不足，暂时无法打开更多文档",
    description: "请关闭部分标签后再试。",
    actions: ["查看已打开标签", "重试"],
  },
  SNAPSHOT_GONE: {
    placement: "inline",
    title: "文档已失效",
    description: "请重新打开此文件。",
    actions: ["重新打开", "返回书库"],
  },
  RENDER_CANCELLED: {
    placement: "silent",
    title: "",
    description: "",
    actions: [],
  },
  IO_ERROR: {
    placement: "inline",
    title: "无法读取文件",
    description: "文件可能已被移动、删除，或没有访问权限。",
    actions: ["重试", "重新定位文件", "返回书库"],
  },
  ENCODING_ERROR: {
    placement: "notice",
    title: "文本编码无法识别，显示可能不正确",
    description: "无法解码此文本文件",
    actions: ["重试", "返回书库"],
  },
  INVALID_ARGUMENT: {
    placement: "toast",
    title: "请求参数有误，请重试",
    description: "",
    actions: ["重试"],
  },
};

export function errorTitle(err: AppErrorPayload): string {
  if (err.code === "UNSUPPORTED_FORMAT" && isEncryptedReason(err)) {
    return "此 PDF 需要密码";
  }
  return ERROR_UI[err.code]?.title ?? "操作失败";
}

export function isEncryptedReason(err: AppErrorPayload): boolean {
  const d = err.details;
  if (!d || typeof d !== "object") return false;
  const r = d as Record<string, unknown>;
  return r.reason === "encrypted" || r.reason === "password" || r.reason === "encrypted_pdf";
}

export function formatLimit(bytes: unknown, fallback = 512): number {
  if (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0) {
    return Math.round(bytes / (1024 * 1024));
  }
  return fallback;
}

export interface ErrorDetailsView {
  limitMiB?: number;
  pinnedMiB?: number;
  budgetMiB?: number;
}

export function detailsView(err: AppErrorPayload): ErrorDetailsView {
  const d = err.details;
  if (!d || typeof d !== "object") return {};
  const r = d as Record<string, unknown>;
  const out: ErrorDetailsView = {};
  if (err.code === "FILE_TOO_LARGE") out.limitMiB = formatLimit(r.limitBytes);
  if (err.code === "BUDGET_EXCEEDED") {
    if (typeof r.pinnedBytes === "number") out.pinnedMiB = Math.round(r.pinnedBytes / (1024 * 1024));
    if (typeof r.limitBytes === "number") out.budgetMiB = Math.round(r.limitBytes / (1024 * 1024));
  }
  return out;
}