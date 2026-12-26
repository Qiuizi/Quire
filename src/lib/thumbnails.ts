//! 会话内缩略图登记表（仅当前进程内存，不落盘、不跨会话）：
//! - Markdown / TXT：由已成功呈现的内容提取标题与少量可见正文，切换主题只换色不重读；
//! - PDF：复用当前已渲染的第 1 页位图，缩到最长边 ≤ 640 的小图；
//! - Office：不生成内容缩略图，由界面回退到统一格式封面。
//! 同一路径重新显式打开后 docId 变化：较旧的迟到结果一律丢弃，不得覆盖新图。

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
}

export const THUMB_MAX_EDGE = 640;
export const THUMB_DECODE_BUDGET_BYTES = 8 * 1024 * 1024;

const map = new Map<string, ThumbEntry>();
const listeners = new Set<() => void>();
let decodeBytes = 0;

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

/** 只有同一快照或更新的快照才能写入；旧快照的迟到结果被丢弃。 */
function accept(key: string, docId: number): boolean {
  const cur = map.get(key);
  if (!cur) return true;
  if (cur.docId === docId) return true;
  if (cur.docId > 0 && docId > 0) return docId > cur.docId;
  if (cur.docId > 0 && docId < 0) return true;
  return false;
}

export function registerTextThumb(path: string, docId: number, data: Omit<TextThumb, "type">): void {
  const key = keyOf(path);
  if (!accept(key, docId)) return;
  map.set(key, { docId, kind: "text", at: Date.now(), data: { type: "text", ...data } });
  emit();
}

export function registerImageThumb(path: string, docId: number, dataUrl: string): void {
  const key = keyOf(path);
  if (!accept(key, docId)) return;
  const approx = Math.round((dataUrl.length * 3) / 4);
  if (approx > THUMB_DECODE_BUDGET_BYTES) return; // 预算上限：过大的图不进缩略图缓存
  const prev = map.get(key);
  if (prev?.data.type === "image") decodeBytes -= Math.round((prev.data.dataUrl.length * 3) / 4);
  decodeBytes += approx;
  while (decodeBytes > THUMB_DECODE_BUDGET_BYTES) {
    // 超预算时丢掉最早登记的图片缩略图
    let oldestKey: string | null = null;
    let oldestAt = Infinity;
    for (const [k, v] of map) {
      if (v.data.type === "image" && v.at < oldestAt && k !== key) {
        oldestAt = v.at;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    const old = map.get(oldestKey);
    if (old?.data.type === "image") decodeBytes -= Math.round((old.data.dataUrl.length * 3) / 4);
    map.delete(oldestKey);
  }
  map.set(key, { docId, kind: "pdf", at: Date.now(), data: { type: "image", dataUrl } });
  emit();
}

export function removeThumb(path: string): void {
  const key = keyOf(path);
  const cur = map.get(key);
  if (!cur) return;
  if (cur.data.type === "image") decodeBytes -= Math.round((cur.data.dataUrl.length * 3) / 4);
  map.delete(key);
  emit();
}

export function clearThumbs(): void {
  if (map.size === 0) return;
  map.clear();
  decodeBytes = 0;
  emit();
}

export function peekThumb(path: string): ThumbData | null {
  return map.get(keyOf(path))?.data ?? null;
}

export function thumbnailStats(): { count: number; decodeBytes: number } {
  return { count: map.size, decodeBytes: Math.max(0, decodeBytes) };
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

/** 把已渲染的页面位图缩成最长边 ≤ maxEdge 的 JPEG/PNG dataURL（缩略图专用小图）。 */
export async function downscaleImageUrl(url: string, maxEdge = THUMB_MAX_EDGE): Promise<string | null> {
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
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return null;
  }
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