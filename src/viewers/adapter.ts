import type React from "react";
import type {
  AppErrorPayload,
  DocumentKind,
  DocumentMeta,
  OpenedDocument,
} from "../services/contract";

export type ViewerMode = "read" | "edit";
export type DrawerSegment = "outline" | "thumbnails" | "annotations";
/** M2 navigation surface used by the left drawer (docs/m2 frontend plan §2.4). */
export type NavigationKind = "outline" | "thumbnails" | "slides" | "sheets" | "none";
export type HighlightColor = "amber" | "mist" | "sage" | "lotus";
export type LegacyHighlightColor = "blue" | "rose";
export type AnchorState = "ok" | "reanchored" | "orphaned";

/** Viewport-space rectangle (clientX/clientY basis) for floating toolbar positioning. */
export interface SelectionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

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
  /** M2: XLSX lightweight cell editing (value / simple formula / save-as). */
  cellEdit?: boolean;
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
  /** M2 backend PDF hit: normalized rects relative to the displayed page box (0..1). */
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  /** Document scroll ratio (M2 backend hit.ratio) used for scrollbar ticks. */
  ratio?: number;
  pageOnly?: boolean;
  locator?: unknown;
  /** Matched text slice (used by Office findText approximation). */
  matchText?: string;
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
  /** Per-line rects in viewport coordinates, top → bottom. */
  lineRects?: SelectionRect[];
  firstLineRect?: SelectionRect | null;
  lastLineRect?: SelectionRect | null;
  quotePrefix?: string;
  quoteSuffix?: string;
}

export interface Annotation {
  id: string;
  kind: "highlight" | "underline" | "note" | "strikeout";
  /** M2 palette (amber/mist/sage/lotus); legacy blue/rose only appear on un-migrated M1 rows. */
  color: HighlightColor | LegacyHighlightColor;
  quote: string;
  note?: string;
  /** 0-based page/slide index (adapter convention; backend stores 1-based). */
  page: number | null;
  /** M2 anchor JSON kept verbatim so updates can round-trip all anchor fields. */
  anchor: unknown;
  createdAt: string;
  updatedAt?: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  anchorState?: AnchorState;
  orphaned?: boolean;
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
  /** M2: left drawer navigation surface for this document. */
  navigationKind?: NavigationKind;
  /** M2: locate an annotation (page / slide / sheet) and let the view pulse the mark. */
  locateAnnotation?(a: Annotation): void;
  /** M2: jump from a command-palette / fulltext hit locator. */
  focusLocator?(anchor: unknown): void;
  /** M2: restore a soft-deleted annotation (undo). */
  restoreAnnotation?(id: string): Promise<Annotation | null>;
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