import type React from "react";
import type { DocumentKind } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { EMPTY_CAPABILITIES, type AdapterCapabilities, type AdapterRuntime, type AdapterStatus, type Annotation, type DocumentHandle, type LocationState, type OutlineNode, type SearchHit, type ThumbnailRequest, type ThumbnailResult } from "../adapter";
import HtmlViewer from "./HtmlViewer";

const CAPS: AdapterCapabilities = { ...EMPTY_CAPABILITIES, edit: true, selection: true };
export class HtmlAdapter implements AdapterRuntime {
  readonly kind: DocumentKind = "html";
  readonly capabilities = CAPS;
  readonly handle: DocumentHandle;
  readonly View: React.ComponentType<{ tabId: string }> = HtmlViewer;
  mode: "read" | "edit" = "read";
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  constructor(handle: DocumentHandle) { this.handle = handle; }
  async open(): Promise<void> { this.setStatus({ state: "ready" }); }
  async close(): Promise<void> { await ipc.releaseDocument(this.handle.docId, this.handle.rev, this.handle.tabId).catch(() => undefined); }
  getStatus(): AdapterStatus { return this.status; }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private setStatus(s: AdapterStatus): void { this.status = s; this.listeners.forEach((fn) => fn()); }
  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> { return { items: [], warnings: [] }; }
  async thumbnail(_r: ThumbnailRequest): Promise<ThumbnailResult> { throw new Error("html thumbnail unsupported"); }
  async *search(q: string): AsyncIterable<SearchHit> { void q; }
  getSelection(): ReturnType<AdapterRuntime["getSelection"]> { return null; }
  annotations = { list: async (): Promise<Annotation[]> => [], add: async (): Promise<Annotation> => { throw new Error("html annotation api"); }, update: async (): Promise<Annotation> => { throw new Error("html annotation api"); }, remove: async (): Promise<void> => undefined };
  location(): LocationState { return { page: null, pageCount: null, progress: 0, zoom: 1, rotation: 0 }; }
  goToPage(): void {} goToOutline(): void {} setZoom(): void {} setRotation(): void {}
  setMode(mode: "read" | "edit"): void { this.mode = mode; this.listeners.forEach((fn) => fn()); }
}
