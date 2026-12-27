//! Office 文档定位纯逻辑（DOCX / PPTX / XLSX）：
//! - 位置（OfficeLocation）↔ 书签锚点（BookmarkAnchor）互转；
//! - 锚点有效性校验：指纹不一致（原文件被替换）、页 / 幻灯片越界、工作表缺失、
//!   目标被隐藏、单元格地址非法；
//! - 进度记录（ProgressRecord）↔ 位置 / 锚点互转。
//!
//! 本模块无 React / DOM 依赖，可被 node 单测直接导入；UI 层（OfficeView）只负责
//! 调用对应 Viewer 的跳转 API，所有“能不能跳到这个位置”的判定都收口在这里。

import type { BookmarkAnchor } from "./bookmarks";
import type { ProgressPatch, ProgressRecord } from "./progress";

/** Quire 支持的三种 Office 格式。 */
export type OfficeDocKind = "docx" | "pptx" | "xlsx";

/** 当前可见位置（判别联合）。与书签锚点 / 进度记录字段一一对应。 */
export type OfficeLocation =
  | { kind: "docx"; page: number; pageFrac?: number; scrollFrac?: number }
  | { kind: "pptx"; slide: number }
  | { kind: "xlsx"; sheet: string; cell?: string };

/** 校验锚点时需要的当前文档上下文（由 Viewer 暴露的计数 / 名称 / 指纹填充）。 */
export interface OfficeContext {
  kind: OfficeDocKind;
  /** DOCX 排版完成后的总页数（未知时省略，跳过越界判定）。 */
  pageCount?: number;
  /** PPTX 总幻灯片数（未知时省略）。 */
  slideCount?: number;
  /** XLSX 当前工作表名顺序（按名字定位，换序不影响；改名 / 删除判失效）。 */
  sheetNames?: readonly string[];
  /** 已知被隐藏的页索引（DOCX 一般不暴露；留空跳过判定）。 */
  hiddenPages?: readonly number[];
  /** 已知被隐藏的幻灯片索引。 */
  hiddenSlides?: readonly number[];
  /** 当前文档内容指纹（DocumentInfo.fingerprint）。 */
  fingerprint?: string;
}

/** 视图就绪后把当前文档上下文上报给 Reader 的回调签名。 */
export type OfficeContextCallback = (ctx: OfficeContext) => void;

const CELL_RE = /^[A-Za-z]{1,3}[1-9][0-9]{0,6}$/;
const FINGERPRINT_RE = /^[0-9a-fA-F]{8,128}$/;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** 字符串是否为 Office 格式 kind。 */
export function isOfficeKind(kind: string | undefined | null): kind is OfficeDocKind {
  return kind === "docx" || kind === "pptx" || kind === "xlsx";
}

/**
 * 归一化 A1 单元格地址：去空白、转大写；非法地址返回 undefined。
 * 合法形式：1–3 个字母列标 + 1–7 位行号（行号首位非 0），如 A1、BC12、XFD1048576。
 */
export function normalizeCellAddress(raw: string | undefined | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim();
  if (!CELL_RE.test(v)) return undefined;
  return v.toUpperCase();
}

/** 归一化内容指纹：去空白、小写；不符合 8–128 位 hex 时返回 undefined。 */
export function normalizeFingerprint(raw: string | undefined | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  return FINGERPRINT_RE.test(v) ? v : undefined;
}

/** 0 基列号 → A1 列标（0→A，25→Z，26→AA）。非法列号返回空串。 */
export function colToLetters(col: number): string {
  if (!Number.isFinite(col) || col < 0) return "";
  let n = Math.floor(col);
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** 0 基行 / 列号 → A1 单元格地址；任一坐标非法返回 undefined。 */
export function cellAddressFromRowCol(row: number, col: number): string | undefined {
  if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0) return undefined;
  const letters = colToLetters(col);
  return letters ? `${letters}${row + 1}` : undefined;
}

/**
 * 书签锚点 → 可见位置。锚点缺少该格式必需的字段（或字段非法）时返回 null，
 * 调用方不得把它当成有效位置。
 */
export function locationFromAnchor(anchor: BookmarkAnchor, kind: OfficeDocKind): OfficeLocation | null {
  if (kind === "docx") {
    if (typeof anchor.page !== "number" || !Number.isInteger(anchor.page) || anchor.page < 0) return null;
    const loc: OfficeLocation = { kind, page: anchor.page };
    if (typeof anchor.pageFrac === "number" && Number.isFinite(anchor.pageFrac)) {
      loc.pageFrac = clamp01(anchor.pageFrac);
    }
    if (typeof anchor.scrollFrac === "number" && Number.isFinite(anchor.scrollFrac)) {
      loc.scrollFrac = clamp01(anchor.scrollFrac);
    }
    return loc;
  }
  if (kind === "pptx") {
    if (typeof anchor.slide !== "number" || !Number.isInteger(anchor.slide) || anchor.slide < 0) return null;
    return { kind, slide: anchor.slide };
  }
  // xlsx：必须有名为 sheet 的工作表；cell 可选，非法时丢弃。
  if (typeof anchor.sheet !== "string" || !anchor.sheet.trim()) return null;
  const loc: OfficeLocation = { kind, sheet: anchor.sheet };
  const cell = normalizeCellAddress(anchor.cell);
  if (cell) loc.cell = cell;
  return loc;
}

/** 可见位置 → 书签锚点。fingerprint 可选；非法字段不会写进锚点。 */
export function anchorFromLocation(loc: OfficeLocation, fingerprint?: string): BookmarkAnchor {
  const anchor: BookmarkAnchor = {};
  const fp = normalizeFingerprint(fingerprint);
  if (fp) anchor.fingerprint = fp;
  switch (loc.kind) {
    case "docx":
      anchor.page = loc.page;
      if (loc.pageFrac !== undefined) anchor.pageFrac = loc.pageFrac;
      if (loc.scrollFrac !== undefined) anchor.scrollFrac = loc.scrollFrac;
      break;
    case "pptx":
      anchor.slide = loc.slide;
      break;
    case "xlsx":
      anchor.sheet = loc.sheet;
      if (loc.cell) anchor.cell = normalizeCellAddress(loc.cell);
      break;
  }
  return anchor;
}

/** 校验失效原因。 */
export type AnchorInvalidReason =
  | "fingerprint-mismatch"
  | "page-out-of-range"
  | "slide-out-of-range"
  | "sheet-missing"
  | "target-hidden"
  | "cell-invalid"
  | "malformed";

export interface AnchorValidation {
  status: "valid" | "invalid";
  /** 失效 / 降级原因；合法且无降级时省略。 */
  reason?: AnchorInvalidReason;
  /** 可直接展示给用户的提示文案。 */
  message?: string;
  /** 解析出的位置（malformed 时为 null；其余情况即使失效也尽量带回原位置供上层记录）。 */
  location: OfficeLocation | null;
}

/**
 * 判断锚点对当前文档是否仍有效。
 *
 * 判定规则：
 * - 锚点字段缺失 / 非法 → malformed；
 * - 保存时与当前文档都带指纹且不一致 → fingerprint-mismatch（原文件被替换），
 *   不允许跳到“貌似正确”的位置；任一方没有指纹（旧数据）→ 兼容，不据此判失效；
 * - DOCX 页码越界 / PPTX 幻灯片越界 → 越界失效；
 * - XLSX 工作表名不在当前列表 → sheet-missing（换序按名字仍能命中；改名 / 删除判失效）；
 * - 目标在隐藏页 / 隐藏幻灯片列表中 → target-hidden；
 * - XLSX 单元格地址非法 → 不判整锚点失效，降级到工作表级并带 cell-invalid 提示。
 */
export function validateAnchor(anchor: BookmarkAnchor, ctx: OfficeContext): AnchorValidation {
  const location = locationFromAnchor(anchor, ctx.kind);
  if (!location) {
    return {
      status: "invalid",
      reason: "malformed",
      message: "书签 / 进度位置信息不完整，无法定位。",
      location: null,
    };
  }

  const savedFp = normalizeFingerprint(anchor.fingerprint);
  const currentFp = normalizeFingerprint(ctx.fingerprint);
  if (savedFp && currentFp && savedFp !== currentFp) {
    return {
      status: "invalid",
      reason: "fingerprint-mismatch",
      message: "原文件内容已变化，已保存的位置可能失效，已回到开头。",
      location,
    };
  }

  if (location.kind === "docx") {
    if (typeof ctx.pageCount === "number") {
      if (location.page < 0 || location.page >= ctx.pageCount) {
        return {
          status: "invalid",
          reason: "page-out-of-range",
          message: "原保存的页码在当前文档中已不存在，已回到开头。",
          location,
        };
      }
    }
    if (ctx.hiddenPages && ctx.hiddenPages.includes(location.page)) {
      return {
        status: "invalid",
        reason: "target-hidden",
        message: "目标页面已被隐藏，无法定位。",
        location,
      };
    }
  } else if (location.kind === "pptx") {
    if (typeof ctx.slideCount === "number") {
      if (location.slide < 0 || location.slide >= ctx.slideCount) {
        return {
          status: "invalid",
          reason: "slide-out-of-range",
          message: "原保存的幻灯片在当前文稿中已不存在，已回到开头。",
          location,
        };
      }
    }
    if (ctx.hiddenSlides && ctx.hiddenSlides.includes(location.slide)) {
      return {
        status: "invalid",
        reason: "target-hidden",
        message: "目标幻灯片已被隐藏，无法定位。",
        location,
      };
    }
  } else {
    if (ctx.sheetNames) {
      if (!ctx.sheetNames.includes(location.sheet)) {
        return {
          status: "invalid",
          reason: "sheet-missing",
          message: "原保存的工作表在当前工作簿中已不存在，已回到开头。",
          location,
        };
      }
    }
    const rawCell = typeof anchor.cell === "string" ? anchor.cell : undefined;
    if (rawCell && !normalizeCellAddress(rawCell)) {
      const degraded: OfficeLocation = { kind: "xlsx", sheet: location.sheet };
      return {
        status: "valid",
        reason: "cell-invalid",
        message: "保存的单元格地址已失效，已定位到所在工作表。",
        location: degraded,
      };
    }
  }
  return { status: "valid", location };
}

/** 进度记录 → 书签锚点（undefined 字段不写入对象）。 */
export function recordToAnchor(record: ProgressRecord): BookmarkAnchor {
  const anchor: BookmarkAnchor = {};
  if (typeof record.page === "number") anchor.page = record.page;
  if (typeof record.pageFrac === "number") anchor.pageFrac = record.pageFrac;
  if (typeof record.scrollFrac === "number") anchor.scrollFrac = record.scrollFrac;
  if (typeof record.slide === "number") anchor.slide = record.slide;
  if (typeof record.sheet === "string") anchor.sheet = record.sheet;
  if (typeof record.cell === "string") anchor.cell = normalizeCellAddress(record.cell);
  if (record.fingerprint) anchor.fingerprint = normalizeFingerprint(record.fingerprint);
  return anchor;
}

/** 进度记录 → 可见位置；记录为空或字段非法时返回 null。 */
export function locationFromRecord(record: ProgressRecord | null | undefined, kind: OfficeDocKind): OfficeLocation | null {
  if (!record) return null;
  return locationFromAnchor(recordToAnchor(record), kind);
}

/**
 * 用当前文档上下文校验一条待恢复的进度记录。
 * 这是“重启 / 切标签后续读”的入口：校验失败时上层不得跳转到猜测位置。
 */
export function restoreTargetFromRecord(
  record: ProgressRecord | null | undefined,
  kind: OfficeDocKind,
  ctx: OfficeContext,
): AnchorValidation {
  if (!record) {
    return { status: "invalid", reason: "malformed", message: undefined, location: null };
  }
  return validateAnchor(recordToAnchor(record), ctx);
}

/** 可见位置 → 进度补丁（不含 at 时间戳，由视图层补上）。 */
export function progressPatchFromLocation(loc: OfficeLocation, fingerprint?: string): ProgressPatch {
  const patch: ProgressPatch = {};
  switch (loc.kind) {
    case "docx":
      patch.page = loc.page;
      if (loc.pageFrac !== undefined) patch.pageFrac = loc.pageFrac;
      if (loc.scrollFrac !== undefined) patch.scrollFrac = loc.scrollFrac;
      break;
    case "pptx":
      patch.slide = loc.slide;
      break;
    case "xlsx":
      patch.sheet = loc.sheet;
      if (loc.cell) patch.cell = normalizeCellAddress(loc.cell);
      break;
  }
  const fp = normalizeFingerprint(fingerprint);
  if (fp) patch.fingerprint = fp;
  return patch;
}

/** 两个位置是否指向同一处（用于“再点一次书签即取消”的同位置判定）。 */
export function sameLocation(a: OfficeLocation, b: OfficeLocation): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "docx":
      return a.page === (b as { page: number }).page;
    case "pptx":
      return a.slide === (b as { slide: number }).slide;
    case "xlsx":
      return (
        a.sheet === (b as { sheet: string }).sheet &&
        (a.cell ?? undefined) === ((b as { cell?: string }).cell ?? undefined)
      );
  }
}

/** 位置的简短展示文案（书签标题 / 状态栏）。 */
export function describeLocation(loc: OfficeLocation): string {
  switch (loc.kind) {
    case "docx":
      return `第 ${loc.page + 1} 页`;
    case "pptx":
      return `第 ${loc.slide + 1} 页幻灯片`;
    case "xlsx":
      return loc.cell ? `${loc.sheet} · ${loc.cell}` : loc.sheet;
  }
}

/**
 * 新打开、且没有可恢复进度 / 外部跳转时的初始位置：
 * DOCX / PPTX 第 1 张；XLSX 取给定工作表名（缺省由视图层填第一张）+ A1。
 */
export function initialLocation(kind: OfficeDocKind, sheetName?: string): OfficeLocation {
  if (kind === "docx") return { kind, page: 0 };
  if (kind === "pptx") return { kind, slide: 0 };
  return { kind, sheet: sheetName ?? "", cell: "A1" };
}
