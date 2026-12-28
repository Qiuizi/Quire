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
  NavigationKind,
  OutlineNode,
  SearchHit,
  SelectionInfo,
  ThumbnailRequest,
  ThumbnailResult,
} from "../adapter";
import { adapterHooks, EMPTY_CAPABILITIES } from "../adapter";
import { createAnnotationRepository, type AnnotationRepository } from "../shared/annotationRepository";
import { readSelectionGeometry } from "../shared/domSelection";
import { PriorityQueue, TextLayerCache } from "../shared/textCache";
import PdfAdapterView from "./PdfAdapterView";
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
  readonly navigationKind: NavigationKind = "outline";
  readonly View: React.ComponentType<{ tabId: string }> = PdfAdapterView;
  mode: "read" | "edit" = "read";
  private _handle: DocumentHandle;
  private pdf: PdfDocumentInfo | null;
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private version = 0;
  private closed = false;
  private recovering = false;
  private annRepo: AnnotationRepository;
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
    this.annRepo = createAnnotationRepository(() => this._handle, () => this.notify());
    // 初始 generation 与全局计数器/标签视图对齐，且保持单调递增，绝不回退到小于后端视口账本的值。
    this.currentGen = Math.max(generations.current(handle.tabId), getTab(handle.tabId).generation || 0);
    if (getTab(handle.tabId).generation !== this.currentGen) {
      viewerStore.patch(handle.tabId, { generation: this.currentGen });
    }
  }

  get handle(): DocumentHandle {
    return this._handle;
  }

  getVersion(): number {
    return this.version;
  }

  getGeneration(): number {
    return this.currentGen;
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
    this.annRepo.dispose();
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
    // 旧代际的 in-flight 条目不再对新代际可见（键含 gen），同时立即清空避免误复用。
    this.inflight.clear();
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
    signal?: AbortSignal,
  ): Promise<LoadedBitmap> {
    const count = this.pageCount();
    if (!Number.isInteger(page) || page < 0 || page >= count) throw makeError("INVALID_ARGUMENT", "页码越界");
    if (!Number.isFinite(scale) || scale <= 0) throw makeError("INVALID_ARGUMENT", "scale 非法");
    if (![0, 90, 180, 270].includes(rot)) throw makeError("INVALID_ARGUMENT", "旋转角非法");
    if (signal?.aborted || this.closed || gen < this.currentGen) {
      throw makeError("RENDER_CANCELLED", "stale generation");
    }
    const key = this.pageKey(page, scale, rot);
    const hit = bitmapCache.get(key);
    if (hit) return { image: hit.image, width: hit.width, height: hit.height };
    // in-flight 按 gen 隔离：新代际绝不复用将被旧取消杀掉的 Promise。
    const flightKey = `${key}@${gen}`;
    const existing = this.inflight.get(flightKey);
    if (existing) return existing;
    const p = this.pageQueue
      .run(visible ? 0 : 1, () => {
        // 出队真正发起 fetch 前再检查一次 generation，排队期间过期的任务直接取消、不占用网络。
        if (this.closed || gen < this.currentGen) throw makeError("RENDER_CANCELLED", "stale before fetch");
        return this.fetchPageBitmap(key, page, scale, rot, gen);
      })
      .finally(() => {
        if (this.inflight.get(flightKey) === p) this.inflight.delete(flightKey);
      });
    this.inflight.set(flightKey, p);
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
    const url = pdfPageUrl({ docId: h.docId, rev: h.rev, page, scale, rot, gen, fmt: "png", tab: h.tabId });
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
    const h0 = this._handle;
    const key = `thumb:${h0.tabId}:${h0.docId}:${h0.rev}:${page}:${round2(req.cssWidth)}:${round2(req.dpr)}`;
    // ImageBitmap 的生命周期由 bitmapCache LRU / releaseTab 统一管理；单个 ThumbItem 卸载不应关闭仍被缓存的位图。
    const releaseFor = (_keyName: string, _image: ImageBitmap) => () => undefined;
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
      if (req.signal?.aborted || this.closed || gen < this.currentGen) {
        throw makeError("RENDER_CANCELLED", "aborted");
      }
      const url = pdfPageUrl({ docId: h.docId, rev: h.rev, page, scale, rot: 0, gen, fmt: "png", tab: h.tabId });
      try {
        const out = await fetchPageBitmap(url, req.signal, "png");
        if (req.signal?.aborted || this.closed || gen < this.currentGen) {
          try { out.image.close(); } catch { /* ignore */ }
          throw makeError("RENDER_CANCELLED", "aborted");
        }
        return out;
      } catch (e) {
        throw toAppError(e);
      }
    }, req.signal);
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
    const geom = readSelectionGeometry(sel);
    if (!geom) return null;
    const node = sel.anchorNode;
    const el = node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
    const pageEl = el?.closest<HTMLElement>(".pdf-page") ?? null;
    const attr = pageEl?.dataset.page;
    const page = attr != null && attr !== "" ? parseInt(attr, 10) : getTab(this._handle.tabId).page;
    if (page == null || !Number.isFinite(page) || this.fallbackPages.has(page)) return null;
    const box = pageEl?.getBoundingClientRect();
    const rects: Array<[number, number, number, number]> = [];
    if (box && box.width > 0 && box.height > 0) {
      for (const r of geom.rects) {
        const x = Math.min(1, Math.max(0, (r.left - box.left) / box.width));
        const y = Math.min(1, Math.max(0, (r.top - box.top) / box.height));
        const w = Math.min(1 - x, Math.max(0, r.width / box.width));
        const h = Math.min(1 - y, Math.max(0, r.height / box.height));
        if (w > 0.0005 && h > 0.0005) rects.push([+x.toFixed(5), +y.toFixed(5), +w.toFixed(5), +h.toFixed(5)]);
      }
    }
    const anchor = rects.length
      ? { kind: "pdf", page: page + 1, rects, rotation: getTab(this._handle.tabId).rotation }
      : null;
    let quotePrefix: string | undefined;
    let quoteSuffix: string | undefined;
    const plain = this.textCache.get(page)?.plainText ?? "";
    const at = plain.indexOf(text);
    if (at >= 0) {
      quotePrefix = at > 0 ? plain.slice(Math.max(0, at - 24), at) : undefined;
      quoteSuffix = at + text.length < plain.length ? plain.slice(at + text.length, at + text.length + 24) : undefined;
    }
    return {
      text,
      page,
      rects: geom.rects,
      anchor,
      lineRects: geom.lineRects,
      firstLineRect: geom.firstLineRect,
      lastLineRect: geom.lastLineRect,
      ...(quotePrefix ? { quotePrefix } : {}),
      ...(quoteSuffix ? { quoteSuffix } : {}),
    };
  }

  annotations = {
    list: (): Promise<Annotation[]> => this.annRepo.list(),
    add: (input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> => this.annRepo.add(input),
    update: (id: string, patch: Partial<Annotation>): Promise<Annotation> => this.annRepo.update(id, patch),
    remove: (id: string): Promise<void> => this.annRepo.remove(id),
  };

  restoreAnnotation(id: string): Promise<Annotation> {
    return this.annRepo.restore(id);
  }

  locateAnnotation(a: Annotation): void {
    if (a.page != null) this.goToPage(a.page);
  }

  focusLocator(anchor: unknown): void {
    const a = anchor as { kind?: string; page?: number } | null;
    if (a?.kind === "pdf" && typeof a.page === "number") this.goToPage(Math.max(0, a.page - 1));
  }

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