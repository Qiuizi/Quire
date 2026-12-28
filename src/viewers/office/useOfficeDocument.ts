import { useEffect, useRef, useState } from "react";
import { progressStore } from "../../lib/progress";
import { hiddenSlidesFromPptx } from "../../lib/pptxHidden";
import type { BookmarkAnchor } from "../../lib/bookmarks";
import {
  anchorFromLocation,
  cellAddressFromRowCol,
  initialLocation,
  normalizeCellAddress,
  progressPatchFromLocation,
  restoreTargetFromRecord,
  validateAnchor,
  type OfficeContext,
  type OfficeContextCallback,
  type OfficeDocKind,
  type OfficeLocation,
} from "../../lib/officePosition";
import { errorMessage } from "../../services/errors";
import type { OfficeLegacyDoc } from "./legacyDoc";

export interface OfficeJumpRequest {
  anchor: BookmarkAnchor;
  nonce: number;
  /** DOCX outline/search approximation: scroll to first page containing this text. */
  searchText?: string;
}

export interface OfficeXlsxViewer extends OfficeViewerLike {
  getCellViewportRect(cell: string | { row: number; col: number }): { x: number; y: number; width: number; height: number } | null;
  getCellAt(clientX: number, clientY: number): { row: number; col: number } | null;
  getScale(): number;
  setSelectionColor(color: string): void;
  canvasElement: HTMLCanvasElement;
}

interface OfficeViewerLike {
  load(source: string | ArrayBuffer): Promise<void>;
  destroy?: () => void;
  pageCount?: number;
  slideCount?: number;
  sheetNames?: readonly string[];
  sheetIndex?: number;
  selectionState?: { activeCell: { row: number; col: number } } | null;
  waitUntilLayoutComplete?: () => Promise<void>;
  scrollToPage?: (index: number, opts?: { behavior?: "auto" | "smooth" }) => void;
  scrollToSlide?: (index: number, opts?: { behavior?: "auto" | "smooth" }) => void;
  goToSheet?: (index: number) => Promise<void> | void;
  scrollToCell?: (ref: string, opts?: { align?: "nearest" | "start" | "center" | "end" }) => Promise<void> | void;
  setSelection?: (input: string) => void;
  getCellViewportRect?: (cell: string | { row: number; col: number }) => { x: number; y: number; width: number; height: number } | null;
  getCellAt?: (clientX: number, clientY: number) => { row: number; col: number } | null;
  getScale?: () => number;
  setSelectionColor?: (color: string) => void;
  canvasElement?: HTMLCanvasElement;
  findText?: (
    query: string,
    opts?: { caseSensitive?: boolean },
  ) => Promise<Array<{ matchIndex: number; text: string; location?: { page?: number } }>>;
  clearFind?: () => void;
}

/**
 * M2: XLSX 的 Sheet 切换统一在左抽屉里完成，隐藏底部内置 Sheet 条（含左右翻页钮与标签条），
 * 但保留右下角缩放滑块，并把它收成悬浮圆角缩放坞，避免占掉 30px 网格高度。
 */
function hideXlsxSheetTabs(host: HTMLElement): void {
  const strip = host.querySelector<HTMLElement>(".xlsx-tab-strip");
  const nav = host.querySelector<HTMLElement>('[data-xlsx-tab-nav="prev"]');
  const bar = strip?.parentElement ?? nav?.parentElement?.parentElement;
  if (!bar) return;
  if (nav?.parentElement) nav.parentElement.style.display = "none";
  if (strip) strip.style.display = "none";
  if (bar.dataset.qxSheetTabs === "hidden") return;
  bar.dataset.qxSheetTabs = "hidden";
  bar.classList.add("qx-xlsx-zoom-dock");
  bar.style.position = "absolute";
  bar.style.right = "16px";
  bar.style.bottom = "14px";
  bar.style.height = "32px";
  bar.style.zIndex = "8";
  bar.style.pointerEvents = "auto";
}

const SAVE_DEBOUNCE_MS = 350;
const SETTLE_CELL_TIMEOUT_MS = 300;

export interface UseOfficeDocumentOptions {
  doc: OfficeLegacyDoc;
  kind: OfficeDocKind;
  loadBytes: (signal?: AbortSignal) => Promise<ArrayBuffer>;
  jumpRequest?: OfficeJumpRequest | null;
  onPresented: () => void;
  onFailed: (message: string) => void;
  onLocationChange?: (loc: OfficeLocation | null) => void;
  onNotice?: (message: string) => void;
  onContext?: OfficeContextCallback;
  onPartial?: (partial: boolean, message?: string) => void;
  onXlsxViewer?: (viewer: OfficeXlsxViewer | null) => void;
}

export function useOfficeDocument(opts: UseOfficeDocumentOptions) {
  const { doc, kind, jumpRequest } = opts;
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [partial, setPartialState] = useState(false);
  const viewerRef = useRef<OfficeViewerLike | null>(null);
  const readyRef = useRef(false);
  const cancelledRef = useRef(false);
  const pendingJumpRef = useRef<OfficeJumpRequest | null>(null);
  const latestJumpRef = useRef<OfficeJumpRequest | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const noticeSetRef = useRef<Set<string>>(new Set());
  const partialRef = useRef(false);
  const applyAnchorRef = useRef<(anchor: BookmarkAnchor, nonce?: number) => Promise<void>>(async () => {});
  const applyJumpRef = useRef<(req: OfficeJumpRequest) => Promise<void>>(async () => {});
  const loadBytesRef = useRef(opts.loadBytes);
  loadBytesRef.current = opts.loadBytes;
  const callbacksRef = useRef(opts);
  callbacksRef.current = opts;
  const fingerprint = doc.info.fingerprint;

  useEffect(() => {
    if (jumpRequest == null) {
      latestJumpRef.current = null;
      return;
    }
    latestJumpRef.current = jumpRequest;
    if (readyRef.current) void applyJumpRef.current(jumpRequest);
    else pendingJumpRef.current = { anchor: jumpRequest.anchor, nonce: jumpRequest.nonce, searchText: jumpRequest.searchText };
  }, [jumpRequest]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    cancelledRef.current = false;
    readyRef.current = false;
    pendingJumpRef.current = null;
    noticeSetRef.current = new Set();
    partialRef.current = false;
    setPartialState(false);
    const ctrl = new AbortController();

    let viewer: OfficeViewerLike | null = null;
    let hiddenSlides: number[] = [];
    let readyResolve: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    const record = progressStore.get(doc.info.path);
    const notify = (message: string) => {
      if (!message || noticeSetRef.current.has(message)) return;
      noticeSetRef.current.add(message);
      callbacksRef.current.onNotice?.(message);
    };
    const markPartial = (message: string) => {
      partialRef.current = true;
      setPartialState(true);
      callbacksRef.current.onPartial?.(true, message);
      notify(message);
    };
    const currentCtx = (): OfficeContext => ({
      kind,
      pageCount: viewer?.pageCount,
      slideCount: viewer?.slideCount,
      sheetNames: viewer?.sheetNames ? [...viewer.sheetNames] : undefined,
      hiddenSlides: hiddenSlides.length ? [...hiddenSlides] : undefined,
      fingerprint,
    });
    const emitLocation = (loc: OfficeLocation | null) => callbacksRef.current.onLocationChange?.(loc);
    const scheduleSave = (loc: OfficeLocation) => {
      if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        if (cancelledRef.current) return;
        progressStore.patch(doc.info.path, { ...progressPatchFromLocation(loc, fingerprint), at: Date.now() });
      }, SAVE_DEBOUNCE_MS);
    };
    const handleVisible = (loc: OfficeLocation | null) => {
      if (cancelledRef.current || !loc) return;
      emitLocation(loc);
      scheduleSave(loc);
    };
    const xlsxLocation = (): OfficeLocation | null => {
      const v = viewer;
      if (!v) return null;
      const names = v.sheetNames ?? [];
      const idx = v.sheetIndex ?? 0;
      const sheet = names[idx] ?? names[0];
      if (!sheet) return null;
      const sel = v.selectionState;
      const cell = sel?.activeCell ? cellAddressFromRowCol(sel.activeCell.row - 1, sel.activeCell.col - 1) : undefined;
      return { kind: "xlsx", sheet, cell };
    };
    const settleXlsxCell = async (cell: string): Promise<void> => {
      const v = viewer;
      if (!v) return;
      const target = normalizeCellAddress(cell);
      if (!target) return;
      const start = Date.now();
      while (Date.now() - start < SETTLE_CELL_TIMEOUT_MS) {
        const sel = v.selectionState;
        const cur = sel?.activeCell ? cellAddressFromRowCol(sel.activeCell.row - 1, sel.activeCell.col - 1) : undefined;
        if (cur === target) return;
        await new Promise((r) => window.setTimeout(r, 30));
      }
    };
    const navigateTo = async (loc: OfficeLocation): Promise<void> => {
      const v = viewer;
      if (!v) return;
      if (loc.kind === "docx") v.scrollToPage?.(loc.page, { behavior: "auto" });
      else if (loc.kind === "pptx") v.scrollToSlide?.(loc.slide, { behavior: "auto" });
      else {
        const names = v.sheetNames ?? [];
        const idx = names.indexOf(loc.sheet);
        if (idx >= 0) {
          await v.goToSheet?.(idx);
          if (loc.cell) {
            await v.scrollToCell?.(loc.cell, { align: "center" });
            try {
              v.setSelection?.(loc.cell);
            } catch {
              /* selection API unavailable: keep cell visible */
            }
            await settleXlsxCell(loc.cell);
          }
        }
      }
    };
    const applyLocation = async (loc: OfficeLocation): Promise<void> => {
      try {
        await navigateTo(loc);
      } catch (e) {
        notify(errorMessage(e));
        return;
      }
      if (cancelledRef.current) return;
      emitLocation(loc);
      scheduleSave(loc);
    };
    const applyAnchor = async (anchor: BookmarkAnchor, nonce?: number): Promise<void> => {
      if (cancelledRef.current || !viewer) return;
      if (nonce !== undefined && latestJumpRef.current && nonce !== latestJumpRef.current.nonce) return;
      const validation = validateAnchor(anchor, currentCtx());
      if (validation.status !== "valid") {
        if (validation.message) notify(validation.message);
        return;
      }
      if (validation.location) await applyLocation(validation.location);
    };
    applyAnchorRef.current = applyAnchor;
    const applyJump = async (req: OfficeJumpRequest): Promise<void> => {
      if (cancelledRef.current || !viewer) return;
      if (req.searchText) {
        if (!viewer.findText) return;
        try {
          const matches = await viewer.findText(req.searchText, { caseSensitive: false });
          const page = matches?.[0]?.location?.page;
          viewer.clearFind?.();
          if (typeof page === "number") viewer.scrollToPage?.(page, { behavior: "smooth" });
        } catch {
          /* best-effort heading/search jump */
        }
        return;
      }
      await applyAnchor(req.anchor, req.nonce);
    };
    applyJumpRef.current = applyJump;

    (async () => {
      try {
        const bytes = await loadBytesRef.current(ctrl.signal);
        if (cancelledRef.current) return;
        const hiddenBytes = kind === "pptx" ? new Uint8Array(bytes).slice() : null;
        host.innerHTML = "";
        setLoading(true);
        if (kind === "docx") {
          const { DocxScrollViewer } = await import("@silurus/ooxml/docx");
          const v = new DocxScrollViewer(host, {
            background: "transparent",
            gap: 24,
            paddingTop: 16,
            pageShadow: "0 18px 44px -20px rgba(0,0,0,.35), 0 0 0 1px var(--border-subtle)",
            onVisiblePageChange: (topIndex) => handleVisible({ kind: "docx", page: topIndex }),
            onError: (err) => markPartial(errorMessage(err)),
            onPartFailure: (f) => markPartial(`部分内容未能加载：${f?.message ?? "未知原因"}`),
          });
          viewer = v as unknown as OfficeViewerLike;
          await v.load(bytes);
          await v.waitUntilLayoutComplete?.();
        } else if (kind === "pptx") {
          const { PptxScrollViewer } = await import("@silurus/ooxml/pptx");
          const v = new PptxScrollViewer(host, {
            background: "transparent",
            gap: 24,
            paddingTop: 16,
            onVisibleSlideChange: (topIndex) => handleVisible({ kind: "pptx", slide: topIndex }),
            onError: (err) => markPartial(errorMessage(err)),
            onPartFailure: (f) => markPartial(`部分内容未能加载：${f?.message ?? "未知原因"}`),
          });
          viewer = v as unknown as OfficeViewerLike;
          await v.load(bytes);
          await v.waitUntilLayoutComplete?.();
          hiddenSlides = hiddenBytes ? await hiddenSlidesFromPptx(hiddenBytes) : [];
        } else {
          const { XlsxViewer } = await import("@silurus/ooxml/xlsx");
          const v = new XlsxViewer(host, {
            onReady: () => readyResolve?.(),
            onSheetChange: () => handleVisible(xlsxLocation()),
            onSelectionStateChange: () => handleVisible(xlsxLocation()),
            onError: (err) => markPartial(errorMessage(err)),
            onPartFailure: (f) => markPartial(`部分内容未能加载：${f?.message ?? "未知原因"}`),
          });
          viewer = v as unknown as OfficeViewerLike;
          await v.load(bytes);
          await Promise.race([readyPromise, new Promise((r) => window.setTimeout(r, 200))]);
          hideXlsxSheetTabs(host);
          requestAnimationFrame(() => {
            if (!cancelledRef.current) hideXlsxSheetTabs(host);
          });
        }
        if (cancelledRef.current) return;
        viewerRef.current = viewer;
        readyRef.current = true;
        if (kind === "xlsx") callbacksRef.current.onXlsxViewer?.(viewer as OfficeXlsxViewer);
        callbacksRef.current.onContext?.(currentCtx());
        const pending = pendingJumpRef.current;
        let applied = false;
        if (pending) {
          await applyJump(pending);
          applied = true;
        } else {
          const restore = restoreTargetFromRecord(record, kind, currentCtx());
          if (restore.status === "valid" && restore.location) {
            await applyAnchor(anchorFromLocation(restore.location, fingerprint));
            applied = true;
          } else if (restore.message) notify(restore.message);
        }
        if (!applied) {
          const init = initialLocation(kind, viewer?.sheetNames?.[0]);
          if (init.kind !== "xlsx" || init.sheet) await applyLocation(init);
        }
        setLoading(false);
        requestAnimationFrame(() => {
          if (!cancelledRef.current) callbacksRef.current.onPresented();
        });
      } catch (e) {
        if (cancelledRef.current) return;
        console.error(e);
        setLoading(false);
        const raw = errorMessage(e);
        const hint =
          kind === "docx" || kind === "pptx" || kind === "xlsx"
            ? "可能是文件已损坏，或是旧版二进制格式（.doc / .ppt / .xls）。Quire 目前支持 DOCX / PPTX / XLSX。"
            : "";
        callbacksRef.current.onFailed(hint ? `${raw}。${hint}` : raw);
      }
    })();

    return () => {
      cancelledRef.current = true;
      ctrl.abort();
      if (kind === "xlsx") callbacksRef.current.onXlsxViewer?.(null);
      if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
      try {
        viewer?.destroy?.();
      } catch (e) {
        console.warn("destroy viewer failed", e);
      }
      viewerRef.current = null;
      readyRef.current = false;
      pendingJumpRef.current = null;
    };
  }, [doc, kind, fingerprint]);

  return { hostRef, loading, partial, partialRef };
}