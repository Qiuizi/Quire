import type React from "react";
import type { AppErrorPayload, DocumentKind } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { makeError, toAppError } from "../../services/errors";
import { ipcM2 } from "../../services/ipcM2";
import { ipcM3 } from "../../services/ipcM3";
import { resolveDocKey } from "../../stores/annotationStore";
import type { EpubAnchor, EpubOpenResult } from "../../services/contractM3";
import type {
  AdapterCapabilities, AdapterRuntime, AdapterStatus, Annotation, DocumentHandle,
  HighlightColor, LocationState, OutlineNode, SearchHit, SelectionInfo, ThumbnailRequest, ThumbnailResult,
} from "../adapter";
import { EMPTY_CAPABILITIES } from "../adapter";
import EpubViewer from "./EpubViewer";

const CAPS: AdapterCapabilities = { ...EMPTY_CAPABILITIES, outline: true, selection: true, annotations: true, typography: true };

function toUiAnnotation(b: Awaited<ReturnType<typeof ipcM2.annotationsList>>[number]): Annotation {
  return {
    id: b.id, kind: b.kind, color: b.color as HighlightColor | "blue" | "rose", quote: b.quote,
    ...(b.note ? { note: b.note } : {}), page: null, anchor: b.anchor, createdAt: b.createdAt,
    updatedAt: b.updatedAt, anchorState: b.anchorState, orphaned: b.orphaned,
  };
}

export class EpubAdapter implements AdapterRuntime {
  readonly kind: DocumentKind = "epub";
  readonly capabilities = CAPS;
  readonly handle: DocumentHandle;
  readonly View: React.ComponentType<{ tabId: string }> = EpubViewer;
  mode: "read" | "edit" = "read";
  navigationKind = "outline" as const;
  book: EpubOpenResult | null = null;
  chapterIndex = 0;
  readonly chapterText = new Map<number, string>();
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private docKey: string | null = null;

  constructor(handle: DocumentHandle) {
    this.handle = handle;
  }

  async open(): Promise<void> {
    this.setStatus({ state: "opening" });
    try {
      this.book = await ipcM3.epubOpen(this.handle.docId, this.handle.rev);
      this.docKey = this.book.docKey;
      this.setStatus({ state: "ready" });
    } catch (e) {
      const raw = e as { code?: string; details?: { reason?: string }; message?: string };
      if (raw?.code === "UNSUPPORTED_FORMAT" && raw?.details?.reason === "drm") {
        this.setStatus({ state: "error", error: makeError("UNSUPPORTED_FORMAT", "受 DRM 保护的 EPUB 暂不支持", { reason: "drm" }) });
      } else {
        this.setStatus({ state: "error", error: toAppError(e) });
      }
    }
  }

  async close(): Promise<void> {
    await ipc.releaseDocument(this.handle.docId, this.handle.rev, this.handle.tabId).catch(() => undefined);
  }

  getStatus(): AdapterStatus { return this.status; }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private setStatus(s: AdapterStatus): void { this.status = s; this.listeners.forEach((fn) => fn()); }

  async loadChapter(index: number): Promise<string> {
    this.chapterIndex = Math.max(0, Math.min(index, Math.max(0, (this.book?.spine.length ?? 1) - 1)));
    if (this.chapterText.has(this.chapterIndex)) return this.chapterText.get(this.chapterIndex)!;
    try {
      const ch = await ipcM3.epubReadChapter(this.handle.docId, this.handle.rev, this.chapterIndex);
      this.chapterText.set(this.chapterIndex, ch.text);
    } catch {
      /* 403/EPUB_RESOURCE_DENIED is treated as missing resource placeholder */
      this.chapterText.set(this.chapterIndex, "");
    }
    this.listeners.forEach((fn) => fn());
    return this.chapterText.get(this.chapterIndex) ?? "";
  }

  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> {
    try {
      const out = await ipcM2.getDocumentOutline(this.handle.docId, this.handle.rev);
      const convert = (items: typeof out.items, depth: number): OutlineNode[] =>
        items.map((it, i) => {
          const a = it.locator as EpubAnchor | null;
          const spine = a && a.kind === "epub" ? a.spineIndex : null;
          return {
            id: `epub-outline-${depth}-${i}`, title: it.title, page: spine, depth,
            children: convert(it.children, depth + 1),
          };
        });
      return { items: convert(out.items, 0), warnings: [] };
    } catch {
      return { items: [], warnings: [] };
    }
  }

  async thumbnail(_req: ThumbnailRequest): Promise<ThumbnailResult> { throw new Error("EPUB thumbnail unsupported"); }
  async *search(_query: string): AsyncIterable<SearchHit> { /* use backend fulltext search */ }
  getSelection(): SelectionInfo | null {
    if (typeof document === "undefined") return null;
    const frame = document.querySelector<HTMLIFrameElement>(".epub-frame");
    let sel: Selection | null = null;
    try { sel = frame?.contentDocument?.getSelection() ?? null; } catch { return null; }
    if (!sel || sel.isCollapsed) return null;
    const text = sel.toString().trim();
    if (!text) return null;
    const rects = Array.from(sel.getRangeAt(0).getClientRects()).filter((r) => r.width > 0);
    if (!rects.length) return null;
    const item = this.book?.spine[this.chapterIndex];
    const anchor: EpubAnchor = { kind: "epub", spineIndex: this.chapterIndex, href: item?.href ?? "" };
    return { text, page: null, rects, anchor, firstLineRect: rects[0] ? { x: rects[0].left, y: rects[0].top, w: rects[0].width, h: rects[0].height } : null };
  }

  annotations = {
    list: async (): Promise<Annotation[]> => {
      if (!this.docKey) return [];
      return (await ipcM2.annotationsList(this.docKey)).map(toUiAnnotation);
    },
    add: async (input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> => {
      const key = this.docKey ?? await resolveDocKey(this.handle.docId, this.handle.rev);
      this.docKey = key;
      const saved = await ipcM2.annotationsPut(key, {
        kind: input.kind, color: input.color, quote: input.quote,
        ...(input.note ? { note: input.note } : {}), anchor: (input.anchor ?? null) as never,
      });
      return toUiAnnotation(saved);
    },
    update: async (id: string, patch: Partial<Annotation>): Promise<Annotation> => {
      const key = this.docKey ?? await resolveDocKey(this.handle.docId, this.handle.rev);
      const current = (await this.annotations.list()).find((a) => a.id === id);
      if (!current) throw new Error("annotation not found");
      const next = { ...current, ...patch };
      const saved = await ipcM2.annotationsPut(key, {
        id, kind: next.kind, color: next.color, quote: next.quote,
        ...(next.note ? { note: next.note } : {}), anchor: (next.anchor ?? null) as never,
      });
      return toUiAnnotation(saved);
    },
    remove: async (id: string): Promise<void> => {
      const key = this.docKey ?? await resolveDocKey(this.handle.docId, this.handle.rev);
      await ipcM2.annotationsDelete(key, id);
    },
  };
  restoreAnnotation = async (id: string): Promise<Annotation | null> => {
    const key = this.docKey ?? await resolveDocKey(this.handle.docId, this.handle.rev);
    return toUiAnnotation(await ipcM2.annotationsRestore(key, id));
  };

  location(): LocationState {
    const total = this.book?.spine.length ?? 0;
    return { page: this.chapterIndex, pageCount: total || null, progress: total ? this.chapterIndex / total : 0, zoom: 1, rotation: 0 };
  }
  goToPage(page: number): void { void this.loadChapter(page); }
  goToOutline(node: OutlineNode): void { if (node.page != null) void this.loadChapter(node.page); }
  locateAnnotation(a: Annotation): void {
    const anchor = a.anchor as EpubAnchor | null;
    if (anchor?.kind === "epub") void this.loadChapter(anchor.spineIndex);
  }
  setZoom(): void {}
  setRotation(): void {}
  setMode(): void { this.mode = "read"; }
}

export type { AppErrorPayload };