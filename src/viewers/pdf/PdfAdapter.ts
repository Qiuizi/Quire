import type React from "react";
import type {
  DocumentKind,
  Outline,
  OutlineItem,
  PageSize,
  PageTextLayer,
  PdfDocumentInfo,
} from "../../services/contract";
import { pdfMetaOf } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { fetchPageBitmap, pdfPageUrl, type BitmapFetchResult } from "../../services/assetProtocol";
import { bitmapCache } from "../../services/bitmapCache";
import { generations } from "../../services/generation";
import { makeError, toAppError } from "../../services/errors";
import { getTab, patchTab, requestJump, viewerStore } from "../../stores/viewerStore";
import type { BookmarkAnchor } from "../../lib/bookmarks";
import type {
  AdapterCapabilities,
  AdapterRuntime,
  AdapterStatus,
  Annotation,
  DocumentHandle,
  LocationState,
  OutlineNode,
  SearchHit,
  SelectionInfo,
  ThumbnailRequest,
  ThumbnailResult,
} from "../adapter";
import { adapterHooks, EMPTY_CAPABILITIES } from "../adapter";
import { LocalAnnotationStore } from "../shared/annotations";
import { PriorityQueue, TextLayerCache } from "../shared/textCache";
import PdfViewer from "./PdfViewer";
import { clampPage, defaultPageSize, round2, thumbScale } from "./pageWindow";
import { searchPageLayer } from "./pdfSearch";

const PDF_CAPS: AdapterCapabilities = {
  ...EMPTY_CAPABILITIES,
  outline: true,
  thumbnails: true,
  search: true,
  selection: true,
  annotations: true,
  zoom: true,
  rotation: true,
  pageNavigation: true,
  typography: false,
};

export interface LoadedBitmap {
  image: ImageBitmap;
  width: number;
  height: number;
}

function mapOutline(items: OutlineItem[], depth: number, path: string): OutlineNode[] {
  return items.map((it, i) => ({
    id: `${path}-${i}`,
    title: it.title,
    page: typeof it.page === "number" ? it.page : null,
    depth,
    children: mapOutline(it.children ?? [], depth + 1, `${path}-${i}`),
  }));
}

export class PdfAdapter implements AdapterRuntime {
  readonly kind: DocumentKind = "pdf";
  readonly capabilities = PDF_CAPS;
  readonly View: React.ComponentType<{ tabId: string }> = PdfViewer;
  mode: "read" | "edit" = "read";
  private _handle: DocumentHandle;
  private pdf: PdfDocumentInfo | null;
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private version = 0;
  private closed = false;
  private recovering = false;
  private annStore: LocalAnnotationStore;
  private textCache = new TextLayerCache(40);
  private pageQueue = new PriorityQueue(4);
  private textQueue = new PriorityQueue(2);
  private ctrls = new Set<AbortController>();
  private inflight = new Map<string, Promise<LoadedBitmap>>();
  private inflightText = new Map<number, Promise<PageTextLayer>>();
  private outlineCache: { items: OutlineNode[]; warnings: string[] } | null = null;
  private outlinePromise: Promise<{ items: OutlineNode[]; warnings: string[] }> | null = null;
  private currentGen = 0;
  private unmappedFound = false;
  private fallbackPages = new Set<number>();

  constructor(handle: DocumentHandle) {
    this._handle = handle;
    this.pdf = pdfMetaOf(handle.meta);
    this.annStore = new LocalAnnotationStore(handle.path);
  }

  get handle(): DocumentHandle {
    return this._handle;
  }

  getVersion(): number {
    return this.version;
  }

  get isPreview(): boolean {
    return this._handle.docId < 0;
  }

  pages(): PageSize[] {
    const p = this.pdf?.pages;
    if (!p || p.length === 0) return [defaultPageSize()];
    return p;
  }

  hasUnmappedGlyphs(): boolean {
    return this.unmappedFound;
  }

  isFallbackPage(page: number): boolean {
    return this.fallbackPages.has(page);
  }

  pageCount(): number {
    return this.pdf?.pageCount || this.pages().length;
  }

  pageSize(index: number): PageSize {
    const list = this.pages();
    return list[clampPage(index, list.length)] ?? defaultPageSize();
  }

  async open(signal?: AbortSignal): Promise<void> {
    if (this.closed) return;
    this.setStatus({ state: "opening" });
    if (this.isPreview) {
      this.setStatus({ state: "ready" });
      return;
    }
    if (!this.pdf) {
      try {
        const meta = await ipc.getDocumentMeta(this._handle.docId, this._handle.rev);
        if (signal?.aborted || this.closed) return;
        this.pdf = pdfMetaOf(meta);
      } catch (e) {
        if (this.closed) return;
        this.setStatus({ state: "error", error: toAppError(e) });
        return;
      }
      if (!this.pdf) {
        this.setStatus({ state: "error", error: makeError("PARSE_FAILED", "缺少 PDF 元信息") });
        return;
      }
    }
    if (this.pdf.encrypted) {
      this.setStatus({
        state: "error",
        error: makeError("UNSUPPORTED_FORMAT", "需要密码的 PDF 暂不支持", { reason: "encrypted" }),
      });
      return;
    }
    this.setStatus({ state: "ready" });
    window.setTimeout(() => {
      if (!this.closed) void this.outline().catch(() => undefined);
    }, 0);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortControllers();
    const h = this._handle;
    this.currentGen = generations.bump(h.tabId, h.docId, true);
    generations.dispose(h.tabId);
    bitmapCache.releaseTab(h.tabId);
    this.textCache.clear();
    this.inflight.clear();
    this.inflightText.clear();
    this.outlineCache = null;
    this.outlinePromise = null;
    await ipc.releaseDocument(h.docId, h.rev, h.tabId).catch(() => undefined);
    this.setStatus({ state: "idle" });
  }

  getStatus(): AdapterStatus {
    return this.status;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setStatus(status: AdapterStatus): void {
    this.status = status;
    this.notify();
  }

  private notify(): void {
    this.version += 1;
    this.listeners.forEach((fn) => {
      try { fn(); } catch { /* ignore */ }
    });
  }

  private abortControllers(): void {
    for (const c of this.ctrls) c.abort();
    this.ctrls.clear();
  }

  /** Called by PdfViewer when zoom/rotation/DPR/mode settles (80ms coalescing in generations). */
  invalidateViewport(immediate = false): number {
    if (this.closed) return this.currentGen;
    const h = this._handle;
    this.currentGen = generations.bump(h.tabId, h.docId, immediate);
    this.abortControllers();
    viewerStore.patch(h.tabId, { generation: this.currentGen });
    this.notify();
    return this.currentGen;
  }

  retryRender(): void {
    this.invalidateViewport(true);
  }

  private pageKey(page: number, scale: number, rot: number): string {
    const h = this._handle;
    return `page:${h.docId}:${h.rev}:${page}:${round2(scale)}:${rot}`;
  }

  async loadPageBitmap(
    page: number,
    scale: number,
    rot: 0 | 90 | 180 | 270,
    gen: number,
    visible: boolean,
  ): Promise<LoadedBitmap> {
    const count = this.pageCount();
    if (!Number.isInteger(page) || page < 0 || page >= count) throw makeError("INVALID_ARGUMENT", "页码越界");
    if (!Number.isFinite(scale) || scale <= 0) throw makeError("INVALID_ARGUMENT", "scale 非法");
    if (![0, 90, 180, 270].includes(rot)) throw makeError("INVALID_ARGUMENT", "旋转角非法");
    const key = this.pageKey(page, scale, rot);
    const hit = bitmapCache.get(key);
    if (hit) return { image: hit.image, width: hit.width, height: hit.height };
    if (gen < this.currentGen) throw makeError("RENDER_CANCELLED", "stale generation");
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = this.pageQueue
      .run(visible ? 0 : 1, () => this.fetchPageBitmap(key, page, scale, rot, gen))
      .finally(() => {
        if (this.inflight.get(key) === p) this.inflight.delete(key);
      });
    this.inflight.set(key, p);
    return p;
  }

  private async fetchPageBitmap(
    key: string,
    page: number,
    scale: number,
    rot: 0 | 90 | 180 | 270,
    gen: number,
  ): Promise<LoadedBitmap> {
    const ctrl = new AbortController();
    this.ctrls.add(ctrl);
    const h = this._handle;
    const url = pdfPageUrl({ docId: h.docId, rev: h.rev, page, scale, rot, gen, fmt: "png" });
    try {
      if (this.isPreview) throw makeError("UNSUPPORTED_FORMAT", "浏览器预览不渲染 PDF 位图");
      const res: BitmapFetchResult = await fetchPageBitmap(url, ctrl.signal, "png");
      if (ctrl.signal.aborted || gen < this.currentGen) {
        try { res.image.close(); } catch { /* ignore */ }
        throw makeError("RENDER_CANCELLED", "stale generation");
      }
      if (res.generation > 0 && res.generation < this.currentGen) {
        try { res.image.close(); } catch { /* ignore */ }
        throw makeError("RENDER_CANCELLED", "stale response generation");
      }
      bitmapCache.put(key, res.image, res.width, res.height, gen, {
        tabId: h.tabId,
        docId: h.docId,
        rev: h.rev,
        kind: "page",
      });
      return { image: res.image, width: res.width, height: res.height };
    } catch (e) {
      const err = toAppError(e);
      if (err.code === "RENDER_CANCELLED") throw err;
      if (err.code === "BUDGET_EXCEEDED") adapterHooks.onRenderBudgetExceeded?.(h.tabId);
      throw err;
    } finally {
      this.ctrls.delete(ctrl);
    }
  }

  async loadPageText(page: number, signal?: AbortSignal): Promise<PageTextLayer> {
    const cached = this.textCache.get(page);
    if (cached) return cached;
    const pending = this.inflightText.get(page);
    if (pending) return pending;
    const p = this.textQueue
      .run(0, async () => {
        try {
          const h = this._handle;
          const layer = await ipc.getPdfPageText(h.docId, h.rev, page);
          if (signal?.aborted) throw makeError("RENDER_CANCELLED", "aborted");
          if (layer.hadUnmappedGlyphs) this.unmappedFound = true;
          if (layer.spans.length === 0) this.fallbackPages.add(page);
          else this.fallbackPages.delete(page);
          this.textCache.set(page, layer);
          return layer;
        } catch (e) {
          throw toAppError(e);
        }
      })
      .finally(() => {
        if (this.inflightText.get(page) === p) this.inflightText.delete(page);
      });
    this.inflightText.set(page, p);
    return p;
  }

  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> {
    if (this.outlineCache) return this.outlineCache;
    if (this.outlinePromise) return this.outlinePromise;
    const h = this._handle;
    if (this.isPreview) {
      this.outlineCache = { items: [], warnings: [] };
      return this.outlineCache;
    }
    this.outlinePromise = ipc
      .getPdfOutline(h.docId, h.rev)
      .then((raw: Outline) => {
        const res = { items: mapOutline(raw.items ?? [], 0, "o"), warnings: raw.warnings ?? [] };
        if (!this.closed && this._handle.docId === h.docId && this._handle.rev === h.rev) this.outlineCache = res;
        return res;
      })
      .catch((e) => {
        const err = toAppError(e);
        this.outlinePromise = null;
        if (err.code === "RENDER_CANCELLED") return { items: [], warnings: [] };
        return { items: [], warnings: ["大纲读取失败"] };
      });
    return this.outlinePromise;
  }

  async thumbnail(req: ThumbnailRequest): Promise<ThumbnailResult> {
    const page = clampPage(req.index, this.pageCount());
    const size = this.pageSize(page);
    const key = `thumb:${this._handle.docId}:${this._handle.rev}:${page}:${round2(req.cssWidth)}:${round2(req.dpr)}`;
    const releaseFor = (keyName: string, image: ImageBitmap) => () => {
      const cur = bitmapCache.peek(keyName);
      if (cur && cur.image === image) bitmapCache.release(keyName);
      else {
        try { image.close(); } catch { /* ignore */ }
      }
    };
    const cached = bitmapCache.get(key);
    if (cached) {
      return {
        index: page,
        width: cached.width,
        height: cached.height,
        source: cached.image,
        release: releaseFor(key, cached.image),
      };
    }
    if (this.isPreview) throw makeError("UNSUPPORTED_FORMAT", "浏览器预览不生成 PDF 缩略图");
    const scale = thumbScale(req.cssWidth, req.dpr, size.widthPt);
    const h = this._handle;
    const gen = req.generation;
    const res = await this.pageQueue.run(2, async () => {
      if (req.signal?.aborted) throw makeError("RENDER_CANCELLED", "aborted");
      const url = pdfPageUrl({ docId: h.docId, rev: h.rev, page, scale, rot: 0, gen, fmt: "png" });
      try {
        const out = await fetchPageBitmap(url, req.signal, "png");
        if (req.signal?.aborted || gen < this.currentGen) {
          try { out.image.close(); } catch { /* ignore */ }
          throw makeError("RENDER_CANCELLED", "aborted");
        }
        return out;
      } catch (e) {
        throw toAppError(e);
      }
    });
    bitmapCache.put(key, res.image, res.width, res.height, gen, {
      tabId: h.tabId,
      docId: h.docId,
      rev: h.rev,
      kind: "thumb",
    });
    return {
      index: page,
      width: res.width,
      height: res.height,
      source: res.image,
      release: releaseFor(key, res.image),
    };
  }

  async *search(query: string, signal?: AbortSignal): AsyncIterable<SearchHit> {
    if (!query.trim()) return;
    const count = this.pageCount();
    for (let page = 0; page < count; page++) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      let layer: PageTextLayer;
      try {
        layer = await this.loadPageText(page, signal);
      } catch (e) {
        const err = toAppError(e);
        if (err.code === "RENDER_CANCELLED") return;
        continue;
      }
      for (const hit of searchPageLayer(layer, query)) yield hit;
    }
  }

  getSelection(): SelectionInfo | null {
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0) return null;
    const text = sel.toString().trim();
    if (!text) return null;
    const rects: DOMRect[] = [];
    for (let i = 0; i < sel.rangeCount; i++) {
      for (const r of Array.from(sel.getRangeAt(i).getClientRects())) rects.push(r);
    }
    const page = getTab(this._handle.tabId).page;
    return { text, page, rects, anchor: { page } };
  }

  annotations = {
    list: async (): Promise<Annotation[]> => this.annStore.list(),
    add: async (input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> => {
      const a = await this.annStore.add(input);
      this.notify();
      return a;
    },
    update: async (id: string, patch: Partial<Annotation>): Promise<Annotation> => {
      const a = await this.annStore.update(id, patch);
      this.notify();
      return a;
    },
    remove: async (id: string): Promise<void> => {
      await this.annStore.remove(id);
      this.notify();
    },
  };

  location(): LocationState {
    const st = getTab(this._handle.tabId);
    const total = this.pageCount();
    const page = st.page ?? 0;
    const progress = total > 1 ? Math.min(1, page / (total - 1)) : 0;
    return { page, pageCount: total, progress, zoom: st.zoom, rotation: st.rotation };
  }

  goToPage(page: number): void {
    const p = clampPage(page, this.pageCount());
    requestJump(this._handle.tabId, p);
  }

  goToOutline(node: OutlineNode): void {
    if (node.page != null) this.goToPage(node.page);
  }

  setZoom(zoom: number | "fit-width" | "fit-page"): void {
    if (typeof zoom === "number") {
      if (!Number.isFinite(zoom)) return;
      patchTab(this._handle.tabId, { zoom: Math.min(4, Math.max(0.25, round2(zoom))), fit: "custom" });
    } else {
      patchTab(this._handle.tabId, { fit: zoom });
    }
    this.notify();
  }

  setRotation(rotation: 0 | 90 | 180 | 270): void {
    const r = rotation === 90 || rotation === 180 || rotation === 270 ? rotation : 0;
    patchTab(this._handle.tabId, { rotation: r });
    this.notify();
  }

  setMode(mode: "read" | "edit"): void {
    this.mode = mode === "edit" ? "read" : mode;
  }

  getCurrentAnchor(): { anchor: BookmarkAnchor; title: string } | null {
    const page = getTab(this._handle.tabId).page ?? 0;
    return { anchor: { page }, title: `第 ${page + 1} 页` };
  }

  jumpToAnchor(anchor: BookmarkAnchor): void {
    if (anchor.page != null) this.goToPage(anchor.page);
  }

  /** SNAPSHOT_GONE: re-open original path with the same tabId; caller re-renders after hook update. */
  async recoverSnapshot(): Promise<boolean> {
    if (this.recovering || this.closed || this.isPreview) return false;
    this.recovering = true;
    const h = this._handle;
    try {
      const opened = await ipc.openDocument(h.path, h.tabId);
      const next = adapterHooks.onSnapshotRecovered?.(h.tabId, opened) ?? null;
      if (!next) {
        void ipc.releaseDocument(opened.docId, opened.rev, h.tabId).catch(() => undefined);
        return false;
      }
      this._handle = next;
      this.pdf = pdfMetaOf(next.meta) ?? this.pdf;
      this.textCache.clear();
      this.inflight.clear();
      this.inflightText.clear();
      this.outlineCache = null;
      this.outlinePromise = null;
      this.unmappedFound = false;
      this.fallbackPages.clear();
      this.currentGen = generations.bump(h.tabId, next.docId, true);
      viewerStore.patch(h.tabId, { generation: this.currentGen });
      this.setStatus({ state: "ready" });
      return true;
    } catch {
      this.setStatus({ state: "error", error: makeError("SNAPSHOT_GONE", "") });
      return false;
    } finally {
      this.recovering = false;
    }
  }
}