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
  normalizeCellAddress,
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
  NavigationKind,
  OutlineNode,
  SearchHit,
  SelectionInfo,
  ThumbnailRequest,
  ThumbnailResult,
} from "../adapter";
import { EMPTY_CAPABILITIES } from "../adapter";
import { createAnnotationRepository, type AnnotationRepository } from "../shared/annotationRepository";
import { readSelectionGeometry } from "../shared/domSelection";
import { getTab, patchTab, requestJump } from "../../stores/viewerStore";
import type { OfficeJumpRequest } from "./useOfficeDocument";
import OfficeAdapterView from "./OfficeAdapterView";

export class OfficeAdapter implements AdapterRuntime {
  readonly kind: DocumentKind;
  readonly officeKind: OfficeDocKind;
  readonly capabilities: AdapterCapabilities;
  readonly navigationKind: NavigationKind;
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
  private annRepo: AnnotationRepository;

  constructor(handle: DocumentHandle) {
    this.handle = handle;
    const k: OfficeDocKind = handle.kind === "pptx" ? "pptx" : handle.kind === "xlsx" ? "xlsx" : "docx";
    this.officeKind = k;
    this.kind = k;
    this.navigationKind = k === "pptx" ? "slides" : k === "xlsx" ? "sheets" : "outline";
    this.capabilities = {
      ...EMPTY_CAPABILITIES,
      pageNavigation: k === "pptx",
      selection: true,
      search: true,
      annotations: true,
      edit: k === "xlsx" || k === "docx",
      cellEdit: k === "xlsx",
    };
    this.annRepo = createAnnotationRepository(() => this.handle, () => this.notify());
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

  getContext(): OfficeContext | null {
    return this.ctx;
  }

  handleLocation(loc: OfficeLocation | null): void {
    const prev = this.lastLoc;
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
    } else if (loc.kind === "xlsx") {
      const sameSheet = prev?.kind === "xlsx" && prev.sheet === loc.sheet;
      const sameCell = prev?.kind === "xlsx" && prev.cell === loc.cell;
      if (!sameSheet || !sameCell) this.notify();
    }
  }

  requestJump(anchor: BookmarkAnchor, searchText?: string): void {
    this.jumpNonce += 1;
    this.jumpReq = { anchor, nonce: this.jumpNonce, ...(searchText ? { searchText } : {}) };
    this.notify();
  }

  getJumpRequest(): OfficeJumpRequest | null {
    return this.jumpReq;
  }

  getLastLocation(): OfficeLocation | null {
    return this.lastLoc;
  }

  /** DOCX outline heading → approximate scroll via viewer.findText(title). */
  jumpToHeading(title: string): void {
    if (this.officeKind !== "docx" || !title.trim()) return;
    this.requestJump({ page: 0 }, title.trim());
  }

  jumpToSlide(slide0: number): void {
    if (this.officeKind !== "pptx") return;
    this.requestJump({ slide: Math.max(0, Math.round(slide0)) });
  }

  jumpToSheet(sheet: string): void {
    if (this.officeKind !== "xlsx" || !sheet) return;
    this.requestJump({ sheet });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.annRepo.dispose();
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
    const geom = readSelectionGeometry(sel);
    if (!geom) return null;
    const page = this.location().page;
    let anchor: unknown = null;
    if (this.officeKind === "pptx" && page != null && Number.isFinite(page)) {
      anchor = { kind: "pptx", slideIndex: page + 1, charStart: 0, charEnd: Array.from(text).length };
    } else if (this.officeKind === "xlsx" && this.lastLoc?.kind === "xlsx" && this.lastLoc.sheet) {
      const idx = this.ctx?.sheetNames?.indexOf(this.lastLoc.sheet) ?? 0;
      anchor = {
        kind: "xlsx",
        sheetName: this.lastLoc.sheet,
        sheetIndex: Math.max(0, idx),
        range: normalizeCellAddress(this.lastLoc.cell) ?? "A1",
      };
    }
    return {
      text,
      page,
      rects: geom.rects,
      anchor,
      lineRects: geom.lineRects,
      firstLineRect: geom.firstLineRect,
      lastLineRect: geom.lastLineRect,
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
    const anchor = a.anchor as { kind?: string; slideIndex?: number; sheetName?: string } | null;
    if (anchor?.kind === "pptx" && typeof anchor.slideIndex === "number") this.jumpToSlide(anchor.slideIndex - 1);
    else if (anchor?.kind === "xlsx" && anchor.sheetName) this.jumpToSheet(anchor.sheetName);
    else if (a.page != null && this.officeKind === "pptx") this.goToPage(a.page);
  }

  focusLocator(locator: unknown): void {
    const anchor = locator as { kind?: string; slideIndex?: number; sheetName?: string; range?: string } | null;
    if (!anchor) return;
    if (anchor.kind === "pptx" && typeof anchor.slideIndex === "number") this.jumpToSlide(anchor.slideIndex - 1);
    else if (anchor.kind === "xlsx" && anchor.sheetName) {
      const cell = anchor.range ? normalizeCellAddress(anchor.range.split(":")[0]) : undefined;
      this.requestJump({ sheet: anchor.sheetName, ...(cell ? { cell } : {}) });
    } else if (anchor.kind === "docx") {
      /* paragraph index has no exact viewer jump target yet — stay on current page */
    }
  }

  focusSearchHit(hit: SearchHit): void {
    const loc = hit.locator as { kind?: string } | null;
    if (loc?.kind === "docx") {
      if (hit.matchText) this.requestJump({ page: 0 }, hit.matchText);
      return;
    }
    if (hit.locator) this.focusLocator(hit.locator);
    if (this.officeKind === "pptx" && hit.page != null) this.goToPage(hit.page);
  }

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