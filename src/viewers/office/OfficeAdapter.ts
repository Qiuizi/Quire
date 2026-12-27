import type React from "react";
import type { DocumentKind } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { generations } from "../../services/generation";
import { bitmapCache } from "../../services/bitmapCache";
import { makeError } from "../../services/errors";
import type { BookmarkAnchor } from "../../lib/bookmarks";
import {
  anchorFromLocation,
  describeLocation,
  isOfficeKind,
  type OfficeContext,
  type OfficeDocKind,
  type OfficeLocation,
} from "../../lib/officePosition";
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
import { EMPTY_CAPABILITIES } from "../adapter";
import { getTab, patchTab, requestJump } from "../../stores/viewerStore";
import type { OfficeJumpRequest } from "./useOfficeDocument";
import OfficeAdapterView from "./OfficeAdapterView";

export class OfficeAdapter implements AdapterRuntime {
  readonly kind: DocumentKind;
  readonly officeKind: OfficeDocKind;
  readonly capabilities: AdapterCapabilities;
  readonly handle: DocumentHandle;
  readonly View: React.ComponentType<{ tabId: string }> = OfficeAdapterView;
  mode: "read" | "edit" = "read";
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private closed = false;
  private jumpReq: OfficeJumpRequest | null = null;
  private jumpNonce = 0;
  private lastLoc: OfficeLocation | null = null;
  private ctx: OfficeContext | null = null;

  constructor(handle: DocumentHandle) {
    this.handle = handle;
    const k: OfficeDocKind = handle.kind === "pptx" ? "pptx" : handle.kind === "xlsx" ? "xlsx" : "docx";
    this.officeKind = k;
    this.kind = k;
    this.capabilities = { ...EMPTY_CAPABILITIES, pageNavigation: k === "pptx", selection: true };
  }

  async open(): Promise<void> {
    if (this.closed) return;
    // open_document 已完成基础元信息读取（handle.meta 随句柄返回）；立即置为 ready，
    // 让 CanvasHost 挂载视图，由视图内部自管排版 loading 与 markPresented/markFailed，避免互相死等。
    this.setStatus({ state: "ready" });
  }

  markPresented(): void {
    if (this.closed) return;
    this.setStatus({ state: "ready" });
  }

  markFailed(message: string): void {
    if (this.closed) return;
    this.setStatus({ state: "error", error: makeError("PARSE_FAILED", message) });
  }

  handleContext(ctx: OfficeContext): void {
    this.ctx = ctx;
    const total = ctx.kind === "pptx" ? ctx.slideCount : ctx.pageCount;
    if (typeof total === "number") patchTab(this.handle.tabId, { pageCount: Math.max(0, total) });
  }

  handleLocation(loc: OfficeLocation | null): void {
    this.lastLoc = loc;
    if (!loc) return;
    if (loc.kind === "pptx") {
      const cur = getTab(this.handle.tabId);
      const total = this.ctx?.slideCount ?? cur.pageCount;
      patchTab(this.handle.tabId, { page: loc.slide, pageCount: total ?? cur.pageCount });
    } else if (loc.kind === "docx") {
      const cur = getTab(this.handle.tabId);
      const total = this.ctx?.pageCount ?? cur.pageCount;
      patchTab(this.handle.tabId, { page: loc.page, pageCount: total ?? cur.pageCount });
    }
  }

  requestJump(anchor: BookmarkAnchor): void {
    this.jumpNonce += 1;
    this.jumpReq = { anchor, nonce: this.jumpNonce };
    this.notify();
  }

  getJumpRequest(): OfficeJumpRequest | null {
    return this.jumpReq;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    generations.bump(this.handle.tabId, this.handle.docId, true);
    generations.dispose(this.handle.tabId);
    bitmapCache.releaseTab(this.handle.tabId);
    await ipc.releaseDocument(this.handle.docId, this.handle.rev, this.handle.tabId).catch(() => undefined);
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
    this.listeners.forEach((fn) => {
      try { fn(); } catch { /* ignore */ }
    });
  }

  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> {
    return { items: [], warnings: [] };
  }

  async thumbnail(_req: ThumbnailRequest): Promise<ThumbnailResult> {
    throw makeError("UNSUPPORTED_FORMAT", "Office 视图暂不提供缩略图");
  }

  async *search(_query: string): AsyncIterable<SearchHit> {
    /* Office search not available in M1 */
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
    return { text, page: this.location().page, rects, anchor: null };
  }

  annotations: {
    list(): Promise<Annotation[]>;
    add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation>;
    update(id: string, patch: Partial<Annotation>): Promise<Annotation>;
    remove(id: string): Promise<void>;
  } = {
    list: async () => [],
    add: async () => {
      throw new Error("annotations not supported");
    },
    update: async () => {
      throw new Error("annotations not supported");
    },
    remove: async () => undefined,
  };

  location(): LocationState {
    const st = getTab(this.handle.tabId);
    const page = st.page;
    const pageCount = st.pageCount;
    const progress =
      page != null && pageCount != null && pageCount > 1 ? Math.min(1, page / (pageCount - 1)) : 0;
    return { page, pageCount, progress, zoom: 1, rotation: 0 };
  }

  goToPage(page: number): void {
    const st = getTab(this.handle.tabId);
    if (!Number.isFinite(page)) return;
    const max = st.pageCount ?? page;
    const p = Math.min(Math.max(0, Math.round(page)), Math.max(0, max));
    requestJump(this.handle.tabId, p);
    if (this.officeKind === "pptx") this.requestJump({ slide: p });
    else if (this.officeKind === "docx") this.requestJump({ page: p });
  }

  goToOutline(_node: OutlineNode): void {
    /* No outline capability in M1 Office adapters. */
  }

  setZoom(): void {
    /* Office viewer zoom is not wired in M1. */
  }

  setRotation(): void {
    /* Not supported. */
  }

  setMode(mode: "read" | "edit"): void {
    this.mode = mode === "edit" ? "read" : mode;
  }

  getCurrentAnchor(): { anchor: BookmarkAnchor; title: string } | null {
    if (this.lastLoc) {
      return {
        anchor: anchorFromLocation(this.lastLoc),
        title: describeLocation(this.lastLoc),
      };
    }
    const st = getTab(this.handle.tabId);
    if (this.officeKind === "pptx" && st.page != null) {
      return { anchor: { slide: st.page }, title: `幻灯片 ${st.page + 1}` };
    }
    if (this.officeKind === "docx" && st.page != null) {
      return { anchor: { page: st.page }, title: `第 ${st.page + 1} 页` };
    }
    return null;
  }

  jumpToAnchor(anchor: BookmarkAnchor): void {
    this.requestJump(anchor);
  }
}

export function createOfficeAdapter(handle: DocumentHandle): OfficeAdapter {
  if (!isOfficeKind(handle.kind)) throw makeError("UNSUPPORTED_FORMAT", "非 Office 文档");
  return new OfficeAdapter(handle);
}