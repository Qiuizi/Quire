import type React from "react";
import type {
  AppErrorPayload,
  DocumentKind,
  DocumentMeta,
  OpenedDocument,
} from "../services/contract";

export type ViewerMode = "read" | "edit";
export type DrawerSegment = "outline" | "thumbnails" | "annotations";

export interface DocumentHandle {
  tabId: string;
  docId: number;
  rev: number;
  kind: DocumentKind;
  path: string;
  rawUrl: string;
  sizeBytes: number;
  meta: DocumentMeta;
  engine?: string;
  /** Browser-preview only: original picked File is looked up by docId in services/preview. */
}

export function handleFromOpened(tabId: string, path: string, opened: OpenedDocument): DocumentHandle {
  return {
    tabId,
    docId: opened.docId,
    rev: opened.rev,
    kind: opened.kind,
    path,
    rawUrl: opened.rawUrl,
    sizeBytes: opened.sizeBytes,
    meta: opened.meta,
    ...(opened.engine ? { engine: opened.engine } : {}),
  };
}

export interface AdapterCapabilities {
  outline: boolean;
  thumbnails: boolean;
  search: boolean;
  selection: boolean;
  annotations: boolean;
  zoom: boolean;
  rotation: boolean;
  pageNavigation: boolean;
  typography: boolean;
  edit: boolean;
}

export interface OutlineNode {
  id: string;
  title: string;
  page: number | null;
  depth: number;
  children: OutlineNode[];
}

export interface ThumbnailRequest {
  index: number;
  cssWidth: number;
  dpr: number;
  generation: number;
  signal?: AbortSignal;
}

export interface ThumbnailResult {
  index: number;
  width: number;
  height: number;
  source: ImageBitmap | string;
  release(): void;
}

export interface SearchHit {
  id: string;
  page: number | null;
  snippet: string;
  quads: Array<{ x: number; y: number; w: number; h: number }>;
}

export interface SearchState {
  query: string;
  hits: SearchHit[];
  activeIndex: number;
  partial: boolean;
}

export interface SelectionInfo {
  text: string;
  page: number | null;
  rects: DOMRect[];
  anchor: unknown;
}

export interface Annotation {
  id: string;
  kind: "highlight" | "underline" | "note";
  color: "blue" | "amber" | "rose";
  quote: string;
  note?: string;
  page: number | null;
  anchor: unknown;
  createdAt: string;
}

export interface LocationState {
  page: number | null;
  pageCount: number | null;
  progress: number;
  zoom: number;
  rotation: 0 | 90 | 180 | 270;
}

export type AdapterStatus =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "ready" }
  | { state: "degraded"; reason: AppErrorPayload }
  | { state: "error"; error: AppErrorPayload };

export interface DocumentAdapter {
  readonly kind: DocumentKind;
  readonly handle: DocumentHandle;
  readonly capabilities: AdapterCapabilities;

  open(signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;

  getStatus(): AdapterStatus;
  subscribe(listener: () => void): () => void;

  outline(): Promise<{ items: OutlineNode[]; warnings: string[] }>;
  thumbnail(req: ThumbnailRequest): Promise<ThumbnailResult>;
  search(query: string, signal?: AbortSignal): AsyncIterable<SearchHit>;
  getSelection(): SelectionInfo | null;

  annotations: {
    list(): Promise<Annotation[]>;
    add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation>;
    update(id: string, patch: Partial<Annotation>): Promise<Annotation>;
    remove(id: string): Promise<void>;
  };

  location(): LocationState;
  goToPage(page: number): void;
  goToOutline(node: OutlineNode): void;
  setZoom(zoom: number | "fit-width" | "fit-page"): void;
  setRotation(rotation: 0 | 90 | 180 | 270): void;

  mode: ViewerMode;
  setMode(mode: ViewerMode): void;

  View: React.ComponentType<{ tabId: string }>;
}

export type AdapterFactory = (handle: DocumentHandle) => DocumentAdapter;

/** Internal runtime extensions used by workbench only (does not alter public DocumentAdapter contract). */
export interface AdapterRuntime extends DocumentAdapter {
  recoverSnapshot?(): Promise<boolean>;
  focusSearchHit?(hit: SearchHit): void;
  canSelectText?(): boolean;
  retryRender?(): void;
  getCurrentAnchor?(): { anchor: import("../lib/bookmarks").BookmarkAnchor; title: string } | null;
  jumpToAnchor?(anchor: import("../lib/bookmarks").BookmarkAnchor): void;
}

export const adapterHooks: {
  onSnapshotRecovered?: (tabId: string, opened: OpenedDocument) => DocumentHandle | null;
  onRenderBudgetExceeded?: (tabId: string) => void;
} = {};

export const EMPTY_CAPABILITIES: AdapterCapabilities = {
  outline: false,
  thumbnails: false,
  search: false,
  selection: false,
  annotations: false,
  zoom: false,
  rotation: false,
  pageNavigation: false,
  typography: false,
  edit: false,
};