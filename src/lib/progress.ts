//! 阅读进度本地持久化（单独使用 `quire.progress.v1`，与书签 / 最近记录隔离）。
//!
//! 旧实现（Reader.tsx 内联）的四个问题在这里统一收口：
//! 1. 每次保存都重新解析整张表，解析失败当成空表 `{}` 再写回 → 其他文档（B）的进度被抹掉；
//! 2. 写入抛异常被静默吞掉 → 界面以为已保存，没有“进度未保存”提示，也没有重试入口；
//! 3. 原键是不可解析 / 结构损坏的 JSON 时，下一次保存直接覆盖原始串，没有任何恢复办法；
//! 4. 会话中的数据与磁盘脱节，读取失败时无从判断旧表里还有什么。
//!
//! 现在的语义（读-改-写 + 会话待写层）：
//! - `get(path)`：先看会话待写层（比磁盘新），再看磁盘基线；空键 / 读取失败 / 损坏都不会抛出。
//! - `patch(path, patch)` / `remove(path)`：只更新会话层，然后尝试落盘。
//! - 落盘 `persist()` 每次都**重新读取**磁盘旧表再合并（其他窗口 / 未知旧数据不被覆盖）：
//!   * 读取失败（`getItem` 抛错）→ `readBlocked = true`，**不写入**，保护旧表；会话保留新位置；
//!     读取恢复后（`retry()` 或下一次 `patch()`）重新读取并合并：待写项覆盖旧值，其余旧项（如 B）原样保留。
//!   * 结构损坏（JSON 解析失败 / 顶层不是对象 / 条目不是对象）→ `corrupt = true`，**普通保存路径绝不覆盖原始串**，
//!     原始串原样留在 `quire.progress.v1`，可读的旧条目尽力抢救到内存；只有显式调用 `repairCorrupt()` 才处理：
//!     先备份原始串到 `quire.progress.v1.corrupt-backup`，成功后才用「抢救条目 + 会话待写项」重建主键。
//!   * 写入失败（配额 / 禁写）→ `dirty = true` + `writeError`，会话保留新位置；`retry()` 成功后清提示。
//!   * 存储键不存在或为空白串 → 视为空键，正常建立新表。
//! - 状态通过 `store.status()` / `store.useStatus()` 暴露给界面：`dirty / readBlocked / corrupt` 三个独立布尔
//!   加 `reason / error / message / pending / corruptRaw`。`retry()` 只负责重试未保存写入（读取受阻时先重读）；
//!   损坏状态下 `retry()` 不会写盘，必须由用户确认后调用 `repairCorrupt()`。
//! - 超过 120 条时按 `at` 从旧到新裁剪，但**永不裁剪尚未成功落盘的待写项**。
//!
//! 设计上保持无 React 依赖的核心（`createProgressStore` 可注入 storage，便于隔离测试），
//! 只有 `useStatus()` 依赖 `useSyncExternalStore`（与 store.ts 的用法一致）。

import { useSyncExternalStore } from "react";
import type { FitMode } from "./pdfMath";

export const PROGRESS_KEY = "quire.progress.v1";
/** 损坏数据修复前，原始损坏串的备份键（只有 repairCorrupt() 会写它）。 */
export const CORRUPT_BACKUP_KEY = "quire.progress.v1.corrupt-backup";
/** 进度表最多保留的文档条数（超出的按 at 最旧优先裁剪，待写项除外）。 */
export const MAX_ENTRIES = 120;

/** 单份文档的阅读进度记录（所有字段可选；不同格式各用各的字段）。 */
export interface ProgressRecord {
  /** PDF：零基页索引；DOCX：当前排版下的零基页索引 */
  page?: number;
  /** PDF：页内相对竖直偏移 0..1；DOCX：页内相对偏移 0..1 */
  pageFrac?: number;
  /** PDF：自定义缩放（fit === "custom" 时有效） */
  scale?: number;
  /** PDF：适配模式 */
  fit?: FitMode;
  /** Markdown / TXT / DOCX 兜底：相对滚动比例 0..1 */
  scrollFrac?: number;
  /** Markdown：最后明确选中的标题锚点 id */
  headingId?: string;
  /** PPTX：零基幻灯片索引 */
  slide?: number;
  /** XLSX：工作表名（区分大小写，原样保存） */
  sheet?: string;
  /** XLSX：单元格地址（A1 形式，统一存大写） */
  cell?: string;
  /** 文档内容指纹（DocumentInfo.fingerprint），用于判断原文件是否被替换 */
  fingerprint?: string;
  /** 最近一次更新 / 保存时间（ms） */
  at?: number;
}

export type ProgressPatch = Partial<ProgressRecord>;

/** 未保存 / 受阻原因：write=写入失败；read=读取旧表失败（暂停覆盖旧表）；corrupt=存储损坏；unavailable=无本地存储。 */
export type ProgressReason = "write" | "read" | "corrupt" | "unavailable";

export interface ProgressStatus {
  /** 有尚未成功写入 localStorage 的会话更改（写失败 / 读取受阻 / 损坏期间的修改都算）。 */
  dirty: boolean;
  /** 最近一次读取旧表失败：已暂停写入，避免用不完整的新表覆盖旧表里的其他文档。 */
  readBlocked: boolean;
  /** 存储里的原始进度串损坏（JSON 无法解析 / 结构不是对象表）：原始串保留在原键，等待 repairCorrupt()。 */
  corrupt: boolean;
  reason: ProgressReason | null;
  /** 最近一次写入失败的原因；写入成功后清空。 */
  error: string | null;
  /** 给界面直接展示的提示文案；无问题时为 null。 */
  message: string | null;
  /** 待写入的文档数（含待删除）。 */
  pending: number;
  /** 损坏时的原始字符串（供界面查看 / 导出）；无损时为 null。 */
  corruptRaw: string | null;
}

export interface ProgressSaveResult {
  /** 本次调用是否已把全部待写更改成功写入本地存储。 */
  saved: boolean;
  /** 更新后的会话记录（remove 时为 null）。 */
  entry: ProgressRecord | null;
  status: ProgressStatus;
}

export interface ProgressRepairResult {
  ok: boolean;
  /** 成功备份原始损坏串的键；未走到备份步骤时为 null。 */
  backupKey: string | null;
  error: string | null;
  status: ProgressStatus;
}

export interface ProgressCorruptInfo {
  raw: string;
  detectedAt: number;
}

export interface ProgressStore {
  /** 读取某文档的当前进度：会话待写层优先，其次磁盘基线；没有 / 损坏 / 不可读时返回 null。 */
  get(path: string): ProgressRecord | null;
  /** 合并更新并尝试落盘；写失败 / 读受阻 / 损坏时会话层仍保留新值，status 给出原因。 */
  patch(path: string, patch: ProgressPatch): ProgressSaveResult;
  /** 删除某文档的进度并尝试落盘（落盘失败时以“待删除”保留在会话层，读取恢复后一并生效）。 */
  remove(path: string): ProgressSaveResult;
  /** 重试未保存写入（读取受阻时先重新读取再合并）；成功返回 true。损坏状态必须走 repairCorrupt()，这里不会写盘。 */
  retry(): boolean;
  /** 修复损坏存储：先把原始串备份到 CORRUPT_BACKUP_KEY，再把「抢救条目 + 会话待写项」写入主键。 */
  repairCorrupt(): ProgressRepairResult;
  /** 当前损坏信息（原始串 + 发现时间）；无损时为 null。 */
  corruptInfo(): ProgressCorruptInfo | null;
  status(): ProgressStatus;
  subscribe(fn: () => void): () => void;
  useStatus(): ProgressStatus;
}

export interface ProgressStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/**
 * 与 bookmarks.ts 的 pathKey 一致的路径归一化：去首尾空白与末尾分隔符、统一反斜杠、小写。
 * 旧版 Reader 直接存 `path.toLowerCase()`；Windows 绝对路径本身就是反斜杠，键保持兼容。
 */
export function progressKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const s = String(e ?? "");
  return s || "localStorage 操作失败";
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const CELL_RE = /^[A-Za-z]{1,3}[1-9][0-9]{0,6}$/;
const FINGERPRINT_RE = /^[0-9a-fA-F]{8,128}$/;

/** 归一化单条进度记录：丢弃非法字段，只保留已知字段；没有任何有效字段时返回 null。 */
export function normalizeProgressRecord(raw: unknown): ProgressRecord | null {
  if (!isPlainObject(raw)) return null;
  const out: ProgressRecord = {};
  if (typeof raw.page === "number" && Number.isFinite(raw.page)) out.page = Math.max(0, Math.round(raw.page));
  if (typeof raw.pageFrac === "number" && Number.isFinite(raw.pageFrac)) out.pageFrac = clamp01(raw.pageFrac);
  if (typeof raw.scale === "number" && Number.isFinite(raw.scale)) out.scale = Math.min(8, Math.max(0.1, raw.scale));
  if (raw.fit === "width" || raw.fit === "page" || raw.fit === "custom") out.fit = raw.fit;
  if (typeof raw.scrollFrac === "number" && Number.isFinite(raw.scrollFrac)) out.scrollFrac = clamp01(raw.scrollFrac);
  if (typeof raw.headingId === "string" && raw.headingId.trim()) out.headingId = raw.headingId;
  if (typeof raw.slide === "number" && Number.isFinite(raw.slide)) out.slide = Math.max(0, Math.round(raw.slide));
  if (typeof raw.sheet === "string" && raw.sheet.trim()) out.sheet = raw.sheet;
  if (typeof raw.cell === "string" && CELL_RE.test(raw.cell.trim())) out.cell = raw.cell.trim().toUpperCase();
  if (typeof raw.fingerprint === "string" && FINGERPRINT_RE.test(raw.fingerprint.trim())) {
    out.fingerprint = raw.fingerprint.trim().toLowerCase();
  }
  if (typeof raw.at === "number" && Number.isFinite(raw.at) && raw.at >= 0) out.at = raw.at;
  // 至少要有一个“位置类”字段才算一条进度；只有时间戳 / 只有缩放的记录没有恢复意义。
  const hasPosition =
    out.page !== undefined ||
    out.pageFrac !== undefined ||
    out.scrollFrac !== undefined ||
    out.headingId !== undefined ||
    out.slide !== undefined ||
    out.sheet !== undefined ||
    out.cell !== undefined ||
    out.fingerprint !== undefined;
  if (!hasPosition) return null;
  return out;
}

type ReadResult =
  | { kind: "empty" }
  | { kind: "ok"; map: Record<string, ProgressRecord>; raw: string }
  | { kind: "corrupt"; raw: string; detail: string; salvaged: Record<string, ProgressRecord> }
  | { kind: "read-failed"; error: string };

function readStorage(storage: ProgressStorage): ReadResult {
  let raw: string | null;
  try {
    raw = storage.getItem(PROGRESS_KEY);
  } catch (e) {
    return { kind: "read-failed", error: errorText(e) };
  }
  // 空键：从未写过 / 被清空；空白串同样视作空键（没有可保留的数据）。
  if (raw == null || raw.trim() === "") return { kind: "empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "corrupt", raw, detail: "不是有效的 JSON", salvaged: {} };
  }
  if (!isPlainObject(parsed)) {
    return { kind: "corrupt", raw, detail: "顶层结构不是对象表", salvaged: {} };
  }
  const map: Record<string, ProgressRecord> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (!isPlainObject(v)) {
      // 任一条目不是对象 → 整表视作结构损坏（不静默丢弃未知内容），可读条目仍尽量抢救。
      return { kind: "corrupt", raw, detail: `条目「${k}」不是对象`, salvaged: salvageEntries(parsed) };
    }
    const rec = normalizeProgressRecord(v);
    if (rec) map[progressKey(k)] = rec;
  }
  return { kind: "ok", map, raw };
}

function salvageEntries(parsed: Record<string, unknown>): Record<string, ProgressRecord> {
  const out: Record<string, ProgressRecord> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (!isPlainObject(v)) continue;
    const rec = normalizeProgressRecord(v);
    if (rec) out[progressKey(k)] = rec;
  }
  return out;
}

function prune(map: Record<string, ProgressRecord>, protect: Set<string>): void {
  const entries = Object.entries(map);
  if (entries.length <= MAX_ENTRIES) return;
  const removable = entries
    .filter(([k]) => !protect.has(k))
    .sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0));
  let over = entries.length - MAX_ENTRIES;
  for (const [k] of removable) {
    if (over <= 0) break;
    delete map[k];
    over--;
  }
}

function defaultStorage(): ProgressStorage | null {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null ? localStorage : null;
  } catch {
    return null;
  }
}

function messageFor(reason: ProgressReason | null, error: string | null): string | null {
  switch (reason) {
    case "corrupt":
      return "阅读进度数据损坏，原始内容已保留。修复会先备份原数据，再重新开始记录进度。";
    case "read":
      return "读取已保存的阅读进度失败，已暂停写入以保护旧进度；稍后会自动重试。";
    case "unavailable":
      return "本地存储不可用，阅读进度无法保存到本机。";
    case "write":
      return `阅读进度未保存${error ? `（${error}）` : ""}，可稍后重试。`;
    default:
      return null;
  }
}

const INITIAL_STATUS: ProgressStatus = {
  dirty: false,
  readBlocked: false,
  corrupt: false,
  reason: null,
  error: null,
  message: null,
  pending: 0,
  corruptRaw: null,
};

/**
 * 创建一份进度存储实例。`getStorage` 每次调用时解析底层 storage（测试里可注入可控故障的假 storage）。
 */
export function createProgressStore(getStorage: () => ProgressStorage | null = defaultStorage): ProgressStore {
  /** 最近一次成功读取 / 写入后的磁盘基线（不含待写层）。 */
  let disk: Record<string, ProgressRecord> = {};
  /** 本次会话里尚未成功落盘的更新（比磁盘新，合并时覆盖磁盘同键旧值）。 */
  let pending: Record<string, ProgressRecord> = {};
  /** 本次会话里尚未成功落盘的删除。 */
  let removed = new Set<string>();
  let diskKnown = false;
  let loaded = false;
  let readBlocked = false;
  let readError: string | null = null;
  let writeError: string | null = null;
  let unavailable = false;
  let corrupt: { info: ProgressCorruptInfo; salvaged: Record<string, ProgressRecord> } | null = null;

  let statusSnapshot: ProgressStatus = INITIAL_STATUS;
  const listeners = new Set<() => void>();

  function isDirty(): boolean {
    return Object.keys(pending).length > 0 || removed.size > 0;
  }

  function computeStatus(): ProgressStatus {
    const dirtyNow = isDirty();
    let reason: ProgressReason | null = null;
    if (corrupt) reason = "corrupt";
    else if (unavailable) reason = "unavailable";
    else if (readBlocked) reason = "read";
    else if (dirtyNow) reason = "write";
    const err = reason === "corrupt" ? null : reason === "unavailable" ? writeError ?? readError ?? "本地存储不可用" : reason === "read" ? readError : reason === "write" ? writeError : null;
    return {
      dirty: dirtyNow,
      readBlocked,
      corrupt: corrupt !== null,
      reason,
      error: err,
      message: messageFor(reason, err),
      pending: Object.keys(pending).length + removed.size,
      corruptRaw: corrupt ? corrupt.info.raw : null,
    };
  }

  function syncStatus(): void {
    const next = computeStatus();
    const same =
      next.dirty === statusSnapshot.dirty &&
      next.readBlocked === statusSnapshot.readBlocked &&
      next.corrupt === statusSnapshot.corrupt &&
      next.reason === statusSnapshot.reason &&
      next.error === statusSnapshot.error &&
      next.message === statusSnapshot.message &&
      next.pending === statusSnapshot.pending &&
      next.corruptRaw === statusSnapshot.corruptRaw;
    if (same) return;
    statusSnapshot = next;
    emit();
  }

  function emit(): void {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        /* 监听器异常不影响存储状态 */
      }
    });
  }

  /** 首次访问时从磁盘加载基线。读失败 / 损坏都不会抛出，只是把状态记下来。 */
  function ensureLoaded(): void {
    if (loaded) return;
    loaded = true;
    const storage = getStorage();
    if (!storage) {
      unavailable = true;
      syncStatus();
      return;
    }
    const r = readStorage(storage);
    if (r.kind === "ok") {
      disk = r.map;
      diskKnown = true;
      readBlocked = false;
    } else if (r.kind === "empty") {
      disk = {};
      diskKnown = true;
      readBlocked = false;
    } else if (r.kind === "corrupt") {
      corrupt = { info: { raw: r.raw, detectedAt: Date.now() }, salvaged: r.salvaged };
      disk = {};
      diskKnown = false;
      readBlocked = false;
    } else {
      disk = {};
      diskKnown = false;
      readBlocked = true;
      readError = r.error;
    }
    syncStatus();
  }

  function sessionEntry(key: string): ProgressRecord | undefined {
    if (Object.prototype.hasOwnProperty.call(pending, key)) return pending[key];
    if (removed.has(key)) return undefined;
    if (!diskKnown) return undefined;
    return disk[key];
  }

  /**
   * 落盘：重新读取磁盘旧表 → 合并（待写项覆盖旧值、待删除项删除、其余旧项原样保留）→ 裁剪 → 写回。
   * 读取失败 / 损坏 / 写入失败时都不破坏会话待写层，返回 false。
   */
  function persist(): boolean {
    const storage = getStorage();
    if (!storage) {
      unavailable = true;
      writeError = writeError ?? "本地存储不可用";
      syncStatus();
      return false;
    }
    if (corrupt) {
      // 原始损坏串必须原样保留，普通保存路径绝不覆盖；只能走 repairCorrupt()。
      syncStatus();
      return false;
    }
    const r = readStorage(storage);
    if (r.kind === "read-failed") {
      // 不知道旧表里还有哪些文档的进度 → 宁可不写，也不覆盖旧表。
      readBlocked = true;
      readError = r.error;
      syncStatus();
      return false;
    }
    if (r.kind === "corrupt") {
      corrupt = { info: { raw: r.raw, detectedAt: Date.now() }, salvaged: r.salvaged };
      disk = {};
      diskKnown = false;
      readBlocked = false;
      readError = null;
      syncStatus();
      return false;
    }
    disk = r.kind === "ok" ? r.map : {};
    diskKnown = true;
    readBlocked = false;
    readError = null;
    unavailable = false;

    const merged: Record<string, ProgressRecord> = { ...disk };
    for (const k of removed) delete merged[k];
    for (const [k, v] of Object.entries(pending)) merged[k] = v;
    prune(merged, new Set(Object.keys(pending)));

    let raw: string;
    try {
      raw = JSON.stringify(merged);
    } catch (e) {
      writeError = errorText(e);
      syncStatus();
      return false;
    }
    try {
      storage.setItem(PROGRESS_KEY, raw);
    } catch (e) {
      writeError = errorText(e);
      syncStatus();
      return false;
    }
    // 只有写成功后才把待写层并入基线并清空待写状态。
    disk = merged;
    pending = {};
    removed = new Set<string>();
    writeError = null;
    syncStatus();
    return true;
  }

  const store: ProgressStore = {
    get(path) {
      ensureLoaded();
      const key = progressKey(path);
      const rec = sessionEntry(key);
      return rec ? { ...rec } : null;
    },

    patch(path, patch) {
      ensureLoaded();
      const key = progressKey(path);
      const prev = sessionEntry(key) ?? {};
      const next = normalizeProgressRecord({ ...prev, ...(patch ?? {}) });
      if (!next) {
        return { saved: !isDirty() && !readBlocked && !corrupt && !unavailable, entry: null, status: statusSnapshot };
      }
      if (next.at === undefined) next.at = Date.now();
      removed.delete(key);
      pending[key] = next;
      const saved = persist();
      return { saved, entry: { ...next }, status: statusSnapshot };
    },

    remove(path) {
      ensureLoaded();
      const key = progressKey(path);
      const exists = Object.prototype.hasOwnProperty.call(pending, key) || (!removed.has(key) && diskKnown && Object.prototype.hasOwnProperty.call(disk, key));
      if (!exists) {
        return { saved: !isDirty() && !readBlocked && !corrupt && !unavailable, entry: null, status: statusSnapshot };
      }
      delete pending[key];
      removed.add(key);
      const saved = persist();
      return { saved, entry: null, status: statusSnapshot };
    },

    retry() {
      ensureLoaded();
      if (corrupt) {
        // 损坏状态必须显式 repairCorrupt()，retry 不会写盘。
        syncStatus();
        return false;
      }
      if (isDirty()) return persist();
      if (unavailable || readBlocked || writeError) {
        // 没有待写项，只是读取受阻 / 存储不可用：重新探测一次，恢复了就清掉受阻状态。
        const storage = getStorage();
        if (!storage) {
          unavailable = true;
          writeError = writeError ?? "本地存储不可用";
          syncStatus();
          return false;
        }
        const r = readStorage(storage);
        if (r.kind === "ok" || r.kind === "empty") {
          disk = r.kind === "ok" ? r.map : {};
          diskKnown = true;
          readBlocked = false;
          readError = null;
          unavailable = false;
          writeError = null;
          syncStatus();
          return true;
        }
        if (r.kind === "corrupt") {
          corrupt = { info: { raw: r.raw, detectedAt: Date.now() }, salvaged: r.salvaged };
          disk = {};
          diskKnown = false;
          readBlocked = false;
          syncStatus();
          return false;
        }
        readBlocked = true;
        readError = r.error;
        syncStatus();
        return false;
      }
      return true;
    },

    repairCorrupt() {
      ensureLoaded();
      if (!corrupt) {
        return { ok: false, backupKey: null, error: "当前没有损坏的阅读进度数据需要修复", status: statusSnapshot };
      }
      const storage = getStorage();
      if (!storage) {
        unavailable = true;
        writeError = "本地存储不可用";
        syncStatus();
        return { ok: false, backupKey: null, error: "本地存储不可用，无法备份与修复", status: statusSnapshot };
      }
      // 第一步：先把原始损坏串备份到独立键；备份失败就什么都不动。
      try {
        storage.setItem(CORRUPT_BACKUP_KEY, corrupt.info.raw);
      } catch (e) {
        writeError = errorText(e);
        syncStatus();
        return { ok: false, backupKey: null, error: `备份损坏数据失败：${errorText(e)}`, status: statusSnapshot };
      }
      // 第二步：用「抢救出的可读条目 + 会话待写项（较新的用户操作优先）」重建一张新表。
      const rebuilt: Record<string, ProgressRecord> = { ...corrupt.salvaged };
      for (const k of removed) delete rebuilt[k];
      for (const [k, v] of Object.entries(pending)) rebuilt[k] = v;
      prune(rebuilt, new Set(Object.keys(pending)));
      let raw: string;
      try {
        raw = JSON.stringify(rebuilt);
        storage.setItem(PROGRESS_KEY, raw);
      } catch (e) {
        writeError = errorText(e);
        syncStatus();
        return { ok: false, backupKey: CORRUPT_BACKUP_KEY, error: `重建进度表失败：${errorText(e)}`, status: statusSnapshot };
      }
      disk = rebuilt;
      diskKnown = true;
      pending = {};
      removed = new Set<string>();
      corrupt = null;
      readBlocked = false;
      readError = null;
      writeError = null;
      unavailable = false;
      syncStatus();
      return { ok: true, backupKey: CORRUPT_BACKUP_KEY, error: null, status: statusSnapshot };
    },

    corruptInfo() {
      ensureLoaded();
      return corrupt ? { ...corrupt.info } : null;
    },

    status() {
      return statusSnapshot;
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    useStatus() {
      return useSyncExternalStore(store.subscribe, store.status, store.status);
    },
  };

  return store;
}

/** 应用默认实例：直接绑定 `localStorage`（每次调用时惰性解析，SSR / 测试环境没有时自动降级为不可用）。 */
export const progressStore: ProgressStore = createProgressStore();

/* ------------------------------------------------------------------ */
/* 便捷导出（默认实例；Reader / App 直接按名调用）                         */
/* ------------------------------------------------------------------ */

/** 读取文档进度；没有 / 损坏 / 不可读时返回 null。 */
export function getProgress(path: string): ProgressRecord | null {
  return progressStore.get(path);
}

/** 兼容旧 Reader 函数名：读取进度。 */
export const loadProgress = getProgress;

/** 兼容旧 Reader 函数名：合并保存进度（返回保存结果与状态，旧调用方可忽略返回值）。 */
export function saveProgress(path: string, patch: ProgressPatch): ProgressSaveResult {
  return progressStore.patch(path, patch);
}

/** 合并更新某文档的进度并尝试落盘。 */
export function patchProgress(path: string, patch: ProgressPatch): ProgressSaveResult {
  return progressStore.patch(path, patch);
}

/** 删除某文档的进度并尝试落盘。 */
export function removeProgress(path: string): ProgressSaveResult {
  return progressStore.remove(path);
}

/** 重试未保存的进度写入（读取受阻时先重新读取并合并）；成功返回 true。 */
export function retryProgress(): boolean {
  return progressStore.retry();
}

/** 修复损坏的进度存储：先备份原始串到 CORRUPT_BACKUP_KEY，再重建主键。 */
export function repairCorruptProgress(): ProgressRepairResult {
  return progressStore.repairCorrupt();
}

export function getProgressStatus(): ProgressStatus {
  return progressStore.status();
}

export function subscribeProgress(fn: () => void): () => void {
  return progressStore.subscribe(fn);
}

export function useProgressStatus(): ProgressStatus {
  return progressStore.useStatus();
}

export function getCorruptProgress(): ProgressCorruptInfo | null {
  return progressStore.corruptInfo();
}