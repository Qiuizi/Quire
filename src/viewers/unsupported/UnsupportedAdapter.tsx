import type React from "react";
import type { AppErrorPayload, DocumentKind, DocumentMeta } from "../../services/contract";
import { ipc } from "../../services/ipc";
import { generations } from "../../services/generation";
import { bitmapCache } from "../../services/bitmapCache";
import { makeError, toAppError } from "../../services/errors";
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

const CAPS: AdapterCapabilities = {
  ...EMPTY_CAPABILITIES,
  selection: true,
};

/** kind = "unknown": capabilities all false; opening surfaces the typed UNSUPPORTED_FORMAT error. */
export class UnsupportedAdapter implements AdapterRuntime {
  readonly kind: DocumentKind = "unknown";
  readonly capabilities: AdapterCapabilities = CAPS;
  readonly handle: DocumentHandle;
  mode: "read" | "edit" = "read";
  readonly View: React.ComponentType<{ tabId: string }>;
  private status: AdapterStatus = { state: "idle" };
  private listeners = new Set<() => void>();
  private closed = false;

  constructor(handle: DocumentHandle, View: React.ComponentType<{ tabId: string }>) {
    this.handle = handle;
    this.View = View;
  }

  async open(): Promise<void> {
    if (this.closed) return;
    this.setStatus({
      state: "error",
      error: makeError("UNSUPPORTED_FORMAT", "暂不支持这种文件格式"),
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    generations.bump(this.handle.tabId, this.handle.docId, true);
    generations.dispose(this.handle.tabId);
    bitmapCache.releaseTab(this.handle.tabId);
    await ipc.releaseDocument(this.handle.docId, this.handle.rev, this.handle.tabId).catch(() => undefined);
    this.notify();
  }

  getStatus(): AdapterStatus {
    return this.status;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setStatus(s: AdapterStatus): void {
    this.status = s;
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  async outline(): Promise<{ items: OutlineNode[]; warnings: string[] }> {
    return { items: [], warnings: [] };
  }

  async thumbnail(_req: ThumbnailRequest): Promise<ThumbnailResult> {
    throw toAppError(makeError("UNSUPPORTED_FORMAT", ""));
  }

  async *search(_query: string): AsyncIterable<SearchHit> {
    /* no results */
  }

  getSelection(): SelectionInfo | null {
    return null;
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
    return {
      page: null,
      pageCount: null,
      progress: 0,
      zoom: 1,
      rotation: 0,
    };
  }

  goToPage(): void {}
  goToOutline(): void {}
  setZoom(): void {}
  setRotation(): void {}
  setMode(mode: "read" | "edit"): void {
    this.mode = mode === "edit" ? "read" : mode;
  }
}

export function metaBasic(name: string, sizeBytes: number): DocumentMeta {
  return { basic: { name, sizeBytes } };
}

export type { AppErrorPayload };