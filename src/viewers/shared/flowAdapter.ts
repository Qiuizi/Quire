import type React from "react";
import type { AppErrorPayload, DecodedText, DocumentKind, DocumentMeta, PageSize } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { toAppError, makeError } from "../../services/errors";
import { generations } from "../../services/generation";
import { bitmapCache } from "../../services/bitmapCache";
import { appearanceStore, setAppearance } from "../../stores/appearanceStore";
import { viewerStore } from "../../stores/viewerStore";
import type { BookmarkAnchor } from "../../lib/bookmarks";
import type {
  AdapterCapabilities,
  AdapterRuntime,
  AdapterStatus,
  Annotation,
  DocumentAdapter,
  DocumentHandle,
  LocationState,
  OutlineNode,
  SearchHit,
  SelectionInfo,
  ThumbnailRequest,
  ThumbnailResult,
} from "../adapter";
import { EMPTY_CAPABILITIES } from "../adapter";
import { LocalAnnotationStore } from "../shared/annotations";
import { renderMarkdown, type MarkdownRenderResult } from "../markdown/markdown";

export interface FlowBridgeState {
  scrollFrac: number;
  headingId?: string;
  headingTitle?: string;
  progress: number;
}

export interface FlowViewBridge {
  scrollToHeading(id: string): boolean;
  scrollToFrac(frac: number): void;
  getState(): FlowBridgeState;
}

const MARKDOWN_CAPS: AdapterCapabilities = {
  ...EMPTY_CAPABILITIES,
  outline: true,
  search: true,
  selection: true,
  annotations: true,
  zoom: true,
  typography: true,
};

const TEXT_CAPS: AdapterCapabilities = {
  ...EMPTY_CAPABILITIES,
  search: true,
  selection: true,
  zoom: true,
  typography: true,
};

export class FlowAdapter implements AdapterRuntime {
  readonly kind: DocumentKind;
  readonly capabilities: AdapterCapabilities;
  private _handle: DocumentHandle;
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private version = 0;
  private decoded: DecodedText | null = null;
  private md: MarkdownRenderResult | null = null;
  private annotationsStore: LocalAnnotationStore;
  private bridge: FlowViewBridge | null = null;
  private closed = false;
  private openCtrl: AbortController | null = null;
  mode: "read" | "edit" = "read";
  readonly View: React.ComponentType<{ tabId: string }>;

  constructor(handle: DocumentHandle, view: React.ComponentType<{ tabId: string }>) {
    this._handle = handle;
    this.kind = handle.kind === "markdown" ? "markdown" : "text";
    this.capabilities = this.kind === "markdown" ? MARKDOWN_CAPS : TEXT_CAPS;
    this.View = view;
    this.annotationsStore = new LocalAnnotationStore(handle.path);
  }

  get handle(): DocumentHandle {
    return this._handle;
  }

  getVersion(): number {
    return this.version;
  }

  getDecoded(): DecodedText | null {
    return this.decoded;
  }

  getMarkdown(): MarkdownRenderResult | null {
    return this.md;
  }

  bindView(bridge: FlowViewBridge | null): void {
    this.bridge = bridge;
  }

  async open(signal?: AbortSignal): Promise<void> {
    if (this.closed) return;
    this.openCtrl = new AbortController();
    const abort = () => this.openCtrl?.abort();
    signal?.addEventListener("abort", abort, { once: true });
    this.setStatus({ state: "opening" });
    try {
      const decoded = await ipc.decodeTextDocument(this._handle.docId, this._handle.rev);
      if (this.closed || signal?.aborted) return;
      this.decoded = decoded;
      if (this.kind === "markdown") this.md = renderMarkdown(decoded.text);
      this.setStatus({ state: "ready" });
    } catch (e) {
      if (this.closed || signal?.aborted) return;
      this.setStatus({ state: "error", error: toAppError(e) });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.openCtrl?.abort();
    const h = this._handle;
    generations.bump(h.tabId, h.docId, true);
    generations.dispose(h.tabId);
    bitmapCache.releaseTab(h.tabId);
    this.bridge = null;
    try {
      await ipc.releaseDocument(h.docId, h.rev, h.tabId).catch(() => undefined);
    } finally {
      this.notify();
    }
  }

  getStatus(): AdapterStatus {
    return this.status;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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

  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> {
    if (this.kind !== "markdown" || !this.md) return { items: [], warnings: [] };
    const convert = (items: MarkdownRenderResult["outline"], depth: number): OutlineNode[] =>
      items.map((it, idx) => ({
        id: it.id,
        title: it.title,
        page: null,
        depth,
        children: convert(it.children, depth + 1),
      }));
    return { items: convert(this.md.outline, 0), warnings: [] };
  }

  async thumbnail(_req: ThumbnailRequest): Promise<ThumbnailResult> {
    throw makeError("UNSUPPORTED_FORMAT", "流式文档不提供缩略图");
  }

  async *search(query: string, signal?: AbortSignal): AsyncIterable<SearchHit> {
    const q = query.trim();
    const text = this.decoded?.text ?? "";
    if (!q) return;
    const lower = text.toLowerCase();
    const needle = q.toLowerCase();
    let from = 0;
    let idx = 0;
    const MAX_HITS = 500;
    while (idx < MAX_HITS) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      const at = lower.indexOf(needle, from);
      if (at < 0) break;
      const start = Math.max(0, at - 32);
      const end = Math.min(text.length, at + q.length + 32);
      const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
      yield { id: `flow-${idx}`, page: null, snippet, quads: [] };
      idx += 1;
      from = at + q.length;
    }
  }

  getSelection(): SelectionInfo | null {
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0) return null;
    const text = sel.toString().trim();
    if (!text) return null;
    const rects: DOMRect[] = [];
    for (let i = 0; i < sel.rangeCount; i++) {
      const rc = sel.getRangeAt(i);
      for (const r of Array.from(rc.getClientRects())) rects.push(r);
    }
    return { text, page: null, rects, anchor: null };
  }

  annotations = {
    list: async (): Promise<Annotation[]> => this.annotationsStore.list(),
    add: async (input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> => {
      const created = await this.annotationsStore.add(input);
      this.notify();
      return created;
    },
    update: async (id: string, patch: Partial<Annotation>): Promise<Annotation> => {
      const updated = await this.annotationsStore.update(id, patch);
      this.notify();
      return updated;
    },
    remove: async (id: string): Promise<void> => {
      await this.annotationsStore.remove(id);
      this.notify();
    },
  };

  location(): LocationState {
    const st = this.bridge?.getState();
    const font = appearanceStore.get().fontSize;
    return {
      page: null,
      pageCount: null,
      progress: st?.progress ?? 0,
      zoom: font / 17,
      rotation: 0,
    };
  }

  goToPage(_page: number): void {
    /* Flow documents have no fixed pages. */
  }

  goToOutline(node: OutlineNode): void {
    if (node.id) this.bridge?.scrollToHeading(node.id);
  }

  setZoom(zoom: number | "fit-width" | "fit-page"): void {
    if (typeof zoom !== "number" || !Number.isFinite(zoom)) return;
    const size = Math.min(28, Math.max(12, Math.round(17 * zoom)));
    setAppearance({ fontSize: size });
  }

  setRotation(_rotation: 0 | 90 | 180 | 270): void {
    /* Not supported for flow documents. */
  }

  setMode(mode: "read" | "edit"): void {
    this.mode = mode === "edit" ? "read" : mode;
  }

  getCurrentAnchor(): { anchor: BookmarkAnchor; title: string } | null {
    const st = this.bridge?.getState();
    if (!st) return null;
    const pct = Math.round(st.progress * 100);
    if (this.kind === "markdown" && st.headingId) {
      return {
        anchor: { headingId: st.headingId, headingTitle: st.headingTitle, scrollFrac: st.scrollFrac },
        title: st.headingTitle || `读至 ${pct}%`,
      };
    }
    if (this.kind === "markdown") {
      return { anchor: { scrollFrac: st.scrollFrac }, title: `读至 ${pct}%` };
    }
    return { anchor: { scrollFrac: st.scrollFrac }, title: `读至 ${pct}%` };
  }

  jumpToAnchor(anchor: BookmarkAnchor): void {
    if (!this.bridge) return;
    if (anchor.headingId && this.bridge.scrollToHeading(anchor.headingId)) return;
    if (anchor.scrollFrac !== undefined) this.bridge.scrollToFrac(anchor.scrollFrac);
  }
}

export function metaForText(encoding: string): DocumentMeta {
  return { text: { encoding, lineCount: 0 } };
}

export type { PageSize, AppErrorPayload };