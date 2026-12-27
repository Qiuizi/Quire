//! 会话内缩略图登记表（仅当前进程内存，不落盘、不跨会话）：
//! - Markdown / TXT：由已成功呈现的内容提取标题与少量可见正文，切换主题只换色不重读；
//! - PDF：复用当前已渲染的第 1 页位图，缩到最长边 ≤ 640 的小图；
//! - Office：不生成内容缩略图，由界面回退到统一格式封面。
//! 同一路径重新显式打开后 docId 变化：较旧的迟到结果一律丢弃，不得覆盖新图。
//!
//! 第三代返修：在途任务持有可检查的代次票据（beginImageThumbTask / isImageThumbTaskCurrent）。
//! clearThumbs / removeThumb / 同路径替换 / 取消任务都会推进代次并作废旧票据，旧任务完成后
//! 调用 registerImageThumb 不能回填；新任务重新取票后可正常写入。
//! 内存分开统计压缩字节（dataURL 解码后的图片文件大小）与按实际像素尺寸估算的解码成本
//! （width × height × 4）；没有像素尺寸的旧调用回退到压缩字节近似（保留旧单测语义）。

import { useSyncExternalStore } from "react";
import type { OutlineNode } from "../platform";

export interface TextThumb {
  type: "text";
  eyebrow: string;
  title: string;
  lines: string[];
}

export interface ImageThumb {
  type: "image";
  dataUrl: string;
}

export type ThumbData = TextThumb | ImageThumb;

interface ThumbEntry {
  docId: number;
  kind: string;
  at: number;
  data: ThumbData;
  /** 仅图片：压缩后的文件字节数（由 dataURL 的 base64 段计算）。 */
  compressedBytes: number;
  /** 仅图片：解码后的内存成本估算（实际图像尺寸 × 4；无尺寸时回退为压缩字节）。 */
  decodeBytes: number;
}

export interface ImageThumbTicket {
  path: string;
  key: string;
  docId: number;
  generation: number;
  epoch: number;
  used: boolean;
}

export interface ImageThumbOptions {
  ticket?: ImageThumbTicket;
  width?: number;
  height?: number;
}

export interface ThumbnailMemoryStats {
  count: number;
  compressedBytes: number;
  decodeBytes: number;
}

export interface DownscaledImage {
  dataUrl: string;
  width: number;
  height: number;
}

export const THUMB_MAX_EDGE = 640;
export const THUMB_DECODE_BUDGET_BYTES = 8 * 1024 * 1024;

const map = new Map<string, ThumbEntry>();
const listeners = new Set<() => void>();
let decodeBytes = 0;
let compressedBytes = 0;

/** 全局清空代次：clearThumbs 后旧票据全部作废（即使该 key 当时还没有缓存条目）。 */
let epoch = 0;
/** 每个 key 的写入代次：任何移除/替换/新任务都会推进，旧票据随即失效。 */
const keyGen = new Map<string, number>();
/** 曾为某个 key 登记过/启动过任务的 docId，用于在清空/移除后阻断无票据的旧写入。 */
const knownDocs = new Map<string, Set<number>>();
/** 被显式移除/清空过的 (key, docId)：没有新票据的迟到写入一律拒绝。 */
const legacyBlocked = new Map<string, Set<number>>();

function keyOf(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

function emit(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* ignore */
    }
  });
}

function bumpKey(key: string): number {
  const next = (keyGen.get(key) ?? 0) + 1;
  keyGen.set(key, next);
  return next;
}

function rememberDoc(key: string, docId: number): void {
  let set = knownDocs.get(key);
  if (!set) {
    set = new Set();
    knownDocs.set(key, set);
  }
  set.add(docId);
}

function blockKnownDocs(key: string): void {
  let blocked = legacyBlocked.get(key);
  if (!blocked) {
    blocked = new Set();
    legacyBlocked.set(key, blocked);
  }
  const docs = knownDocs.get(key);
  if (docs) for (const id of docs) blocked.add(id);
  const cur = map.get(key);
  if (cur) blocked.add(cur.docId);
}

/** 只有同一快照或更新的快照才能写入；旧快照的迟到结果被丢弃。 */
function accept(key: string, docId: number): boolean {
  const cur = map.get(key);
  if (!cur) return true;
  if (cur.docId === docId) return true;
  if (cur.docId > 0 && docId > 0) return docId > cur.docId;
  if (cur.docId > 0 && docId < 0) return true;
  return false;
}

/** 压缩后图片字节数：dataURL 的 base64 段解码后的实际字节数。 */
export function compressedByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl.length;
  const b64 = dataUrl.slice(comma + 1);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return dataUrl.length;
  const compact = b64.replace(/\s+/g, "");
  const pad = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((compact.length * 3) / 4) - pad);
}

/** 解码后的内存估算：优先使用真实图像像素尺寸（RGBA 4 字节/像素）；缺失时回退到压缩字节近似。 */
export function estimateDecodeBytes(dataUrl: string, width?: number, height?: number): number {
  if (width && height && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return Math.round(width * height * 4);
  }
  return compressedByteLength(dataUrl);
}

/** 开始一次图片缩略图任务：推进该路径代次并返回票据（旧任务票据立即失效）。 */
export function beginImageThumbTask(path: string, docId: number): ImageThumbTicket {
  const key = keyOf(path);
  const generation = bumpKey(key);
  rememberDoc(key, docId);
  return { path, key, docId, generation, epoch, used: false };
}

/** 任务完成时检查自己的票据是否仍然有效（未被清空/移除/替换/取消）。 */
export function isImageThumbTaskCurrent(ticket: ImageThumbTicket | null | undefined): boolean {
  if (!ticket || ticket.used) return false;
  if (ticket.epoch !== epoch) return false;
  if ((keyGen.get(ticket.key) ?? 0) !== ticket.generation) return false;
  return accept(ticket.key, ticket.docId);
}

/** 关闭标签/卸载阅读器时取消该路径的在途图片任务（不影响已缓存的缩略图）。 */
export function cancelImageThumbTasks(path: string): void {
  bumpKey(keyOf(path));
}

function subtractImage(entry: ThumbEntry): void {
  if (entry.data.type !== "image") return;
  decodeBytes -= entry.decodeBytes;
  compressedBytes -= entry.compressedBytes;
}

export function registerTextThumb(path: string, docId: number, data: Omit<TextThumb, "type">): void {
  const key = keyOf(path);
  rememberDoc(key, docId);
  if (!accept(key, docId)) return;
  const prev = map.get(key);
  if (prev) subtractImage(prev);
  bumpKey(key); // 同路径内容被文本缩略图替换：作废该路径的在途图片票据
  map.set(key, {
    docId,
    kind: "text",
    at: Date.now(),
    data: { type: "text", ...data },
    compressedBytes: 0,
    decodeBytes: 0,
  });
  emit();
}

/**
 * 登记图片缩略图。第四参数可传票据，或 { ticket, width, height }。
 * - 带票据：必须是当前有效票据；用于真实异步任务，清空/移除/替换后旧票据写不进来；
 * - 不带票据：兼容旧调用；但该 (path, docId) 被 clearThumbs/removeThumb 明确作废过时拒绝，
 *   必须通过 beginImageThumbTask 取新票据后再写入。
 */
export function registerImageThumb(
  path: string,
  docId: number,
  dataUrl: string,
  opts?: ImageThumbOptions | ImageThumbTicket,
): boolean {
  const key = keyOf(path);
  rememberDoc(key, docId);
  let ticket: ImageThumbTicket | undefined;
  let width: number | undefined;
  let height: number | undefined;
  if (opts && typeof opts === "object") {
    if ("ticket" in opts) {
      ticket = opts.ticket;
      width = opts.width;
      height = opts.height;
    } else if ("generation" in opts && "key" in opts) {
      ticket = opts as ImageThumbTicket;
    }
  }
  if (ticket) {
    if (
      ticket.key !== key ||
      ticket.docId !== docId ||
      ticket.used ||
      ticket.epoch !== epoch ||
      (keyGen.get(key) ?? 0) !== ticket.generation ||
      !accept(key, docId)
    ) {
      return false;
    }
  } else {
    if (legacyBlocked.get(key)?.has(docId)) return false;
    if (!accept(key, docId)) return false;
  }

  const compressed = compressedByteLength(dataUrl);
  const decode = estimateDecodeBytes(dataUrl, width, height);
  if (decode > THUMB_DECODE_BUDGET_BYTES) return false;

  const prev = map.get(key);
  if (prev) subtractImage(prev);
  // 超预算时按插入顺序丢掉最早的图片缩略图（不丢正在写入的这一张）
  while (decodeBytes + decode > THUMB_DECODE_BUDGET_BYTES) {
    let victim: string | null = null;
    for (const [k, v] of map) {
      if (k !== key && v.data.type === "image") {
        victim = k;
        break;
      }
    }
    if (!victim) break;
    const old = map.get(victim);
    if (old) subtractImage(old);
    map.delete(victim);
  }
  decodeBytes = Math.max(0, decodeBytes + decode);
  compressedBytes = Math.max(0, compressedBytes + compressed);
  map.set(key, {
    docId,
    kind: "pdf",
    at: Date.now(),
    data: { type: "image", dataUrl },
    compressedBytes: compressed,
    decodeBytes: decode,
  });
  // 写入成功推进代次并消费票据：同路径旧任务的迟到结果不能再覆盖这张新图
  bumpKey(key);
  if (ticket) ticket.used = true;
  emit();
  return true;
}

export function removeThumb(path: string): void {
  const key = keyOf(path);
  bumpKey(key); // 即使当前还没有缓存，也要作废在途任务
  blockKnownDocs(key);
  const cur = map.get(key);
  if (!cur) return;
  subtractImage(cur);
  map.delete(key);
  emit();
}

export function clearThumbs(): void {
  epoch += 1; // 全局作废所有在途图片任务票据
  for (const key of knownDocs.keys()) blockKnownDocs(key);
  const had = map.size > 0;
  map.clear();
  decodeBytes = 0;
  compressedBytes = 0;
  if (had) emit();
}

export function peekThumb(path: string): ThumbData | null {
  return map.get(keyOf(path))?.data ?? null;
}

/** 兼容旧单测/旧脚本的摘要：count 与解码成本估算。 */
export function thumbnailStats(): { count: number; decodeBytes: number } {
  return { count: map.size, decodeBytes: Math.max(0, decodeBytes) };
}

/** 分开统计：条目数、压缩后图片字节数、按图像尺寸估算的解码内存成本。 */
export function thumbnailMemoryStats(): ThumbnailMemoryStats {
  return {
    count: map.size,
    compressedBytes: Math.max(0, compressedBytes),
    decodeBytes: Math.max(0, decodeBytes),
  };
}

export function useThumb(path: string): ThumbData | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => peekThumb(path),
    () => peekThumb(path),
  );
}

/** 把已渲染的页面位图缩成最长边 ≤ maxEdge 的 JPEG dataURL，并返回实际像素尺寸。 */
export async function downscaleImage(url: string, maxEdge = THUMB_MAX_EDGE): Promise<DownscaledImage | null> {
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (!w0 || !h0) return null;
    const ratio = Math.min(1, maxEdge / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * ratio));
    const h = Math.max(1, Math.round(h0 * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    return { dataUrl, width: w, height: h };
  } catch {
    return null;
  }
}

/** 兼容旧调用：只返回 dataURL。 */
export async function downscaleImageUrl(url: string, maxEdge = THUMB_MAX_EDGE): Promise<string | null> {
  const res = await downscaleImage(url, maxEdge);
  return res?.dataUrl ?? null;
}

function squash(s: string): string {
  return s.replace(/[\s\u00a0\u3000]+/g, " ").trim();
}

/**
 * 从已渲染的 Markdown 结果提取预览：标题、可选引导行（如「数据结构 / 第六章 / 课堂笔记」）、
 * 两行正文摘要。只读取已经成功呈现的 HTML，不读原文件、不联网。
 */
export function buildTextThumbFromMarkdown(html: string, outline: OutlineNode[], fallbackTitle: string): Omit<TextThumb, "type"> {
  let title = outline.find((n) => n.level === 1)?.title ?? outline[0]?.title ?? "";
  let eyebrow = "Markdown 笔记";
  const lines: string[] = [];
  try {
    const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, "text/html");
    const root = doc.getElementById("root");
    if (root) {
      if (!title) title = squash(root.querySelector("h1,h2,h3")?.textContent ?? "");
      const paras: string[] = [];
      root.querySelectorAll("p").forEach((p) => {
        const t = squash(p.textContent ?? "");
        if (t) paras.push(t);
      });
      let start = 0;
      if (paras.length > 0 && paras[0].length <= 48 && /\//.test(paras[0])) {
        eyebrow = paras[0].replace(/\s*\/\s*/g, " / ");
        start = 1;
      }
      for (let i = start; i < paras.length && lines.length < 2; i++) {
        const t = paras[i];
        lines.push(t.length > 58 ? `${t.slice(0, 57)}…` : t);
      }
      if (lines.length === 0) {
        root.querySelectorAll("li").forEach((li) => {
          if (lines.length >= 2) return;
          const t = squash(li.textContent ?? "");
          if (t) lines.push(t.length > 58 ? `${t.slice(0, 57)}…` : t);
        });
      }
    }
  } catch {
    /* ignore */
  }
  return { eyebrow, title: title || fallbackTitle.replace(/\.[^.]+$/, ""), lines };
}

export function buildTextThumbFromPlain(text: string, fallbackTitle: string): Omit<TextThumb, "type"> {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const t = squash(raw);
    if (!t) continue;
    lines.push(t.length > 58 ? `${t.slice(0, 57)}…` : t);
    if (lines.length >= 2) break;
  }
  return { eyebrow: "纯文本", title: fallbackTitle.replace(/\.[^.]+$/, ""), lines };
}