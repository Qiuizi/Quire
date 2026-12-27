import { useEffect, useRef, useState } from "react";
import { type DocHandle, api, errorMessage } from "../platform";
import { progressStore } from "../lib/progress";
import { hiddenSlidesFromPptx } from "../lib/pptxHidden";
import type { BookmarkAnchor } from "../lib/bookmarks";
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
} from "../lib/officePosition";

/** 外部要求跳转到某个书签 / 续读目标；nonce 递增用于取消过期跳转。 */
export interface OfficeJumpRequest {
  anchor: BookmarkAnchor;
  nonce: number;
}

export type OfficeViewProps = {
  doc: DocHandle;
  active: boolean;
  onPresented: () => void;
  onFailed: (message: string) => void;
  /** 当前可见位置（节流后）变化时回调；Reader 用来显示状态栏 / 构造书签。 */
  onLocationChange?: (loc: OfficeLocation | null) => void;
  /** 需要告知用户的失效 / 降级信息（原文件被替换、目标工作表 / 单元格 / 页找不到、局部加载失败等）。 */
  onNotice?: (message: string) => void;
  /** 外部跳转请求；nonce 变化时执行，新请求覆盖旧请求，卸载 / 换快照后丢弃。 */
  jumpRequest?: OfficeJumpRequest | null;
  /** 视图就绪后把当前文档上下文（页数 / 幻灯片数 / 工作表名 / 指纹等）上报给 Reader。 */
  onContext?: OfficeContextCallback;
  /** 局部内容失败时回调：partial=true 表示内容有缺失，不能当成完整加载；message 为详情。 */
  onPartial?: (partial: boolean, message?: string) => void;
};

/**
 * Viewer 暴露给本视图的最小结构（三类 Viewer 共用）。
 * 只声明我们实际用到的成员；方法 / 计数缺失时按降级路径处理。
 */
interface OfficeViewerLike {
  load(source: string | ArrayBuffer): Promise<void>;
  destroy?: () => void;
  pageCount?: number;
  slideCount?: number;
  sheetNames?: readonly string[];
  sheetIndex?: number;
  selectionState?: { activeCell: { row: number; col: number } } | null; // @silurus/ooxml: 1-based
  topVisiblePage?: number;
  topVisibleSlide?: number;
  waitUntilLayoutComplete?: () => Promise<void>;
  scrollToPage?: (index: number, opts?: { behavior?: "auto" | "smooth" }) => void;
  scrollToSlide?: (index: number, opts?: { behavior?: "auto" | "smooth" }) => void;
  goToSheet?: (index: number) => Promise<void> | void;
  scrollToCell?: (ref: string, opts?: { align?: "nearest" | "start" | "center" | "end" }) => Promise<void> | void;
  setSelection?: (input: string) => void;
}

const SAVE_DEBOUNCE_MS = 350;
/** XLSX 跳格后等待选区落到目标单元格的最长时间（ms）。 */
const SETTLE_CELL_TIMEOUT_MS = 300;

/**
 * Office 文档（DOCX / PPTX / XLSX）视图。
 * 解析与排版交给 @silurus/ooxml（Rust → WASM，Canvas 2D 绘制），本视图负责：
 * - 把快照字节喂给对应 Viewer 并管理生命周期；
 * - 排版完成后恢复上次阅读位置 / 应用外部书签跳转（过期请求自动作废）；
 * - 无历史进度与跳转时上报初始位置并防抖落盘；
 * - 位置稳定变化后防抖保存阅读进度；
 * - 把局部加载失败 / 失效目标转成 onNotice 与可见提示，不把缺失内容当成完整加载。
 * 致命解析错误交给上层恢复卡（onFailed）。
 */
export default function OfficeView({
  doc,
  active,
  onPresented,
  onFailed,
  onLocationChange,
  onNotice,
  jumpRequest,
  onContext,
  onPartial,
}: OfficeViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [partial, setPartial] = useState(false);

  const viewerRef = useRef<OfficeViewerLike | null>(null);
  const readyRef = useRef(false);
  const cancelledRef = useRef(false);
  const pendingJumpRef = useRef<{ anchor: BookmarkAnchor; nonce: number } | null>(null);
  const latestJumpRef = useRef<OfficeJumpRequest | null>(null);
  const locationRef = useRef<OfficeLocation | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const noticeSetRef = useRef<Set<string>>(new Set());
  const partialRef = useRef(false);
  const applyAnchorRef = useRef<(anchor: BookmarkAnchor, nonce?: number) => Promise<void>>(async () => {});

  // 回调存入 ref，避免上层函数引用变化导致主加载 effect 重新执行。
  const callbacksRef = useRef({ onPresented, onFailed, onLocationChange, onNotice, onContext, onPartial });
  callbacksRef.current = { onPresented, onFailed, onLocationChange, onNotice, onContext, onPartial };

  const kind = doc.info.kind;
  const fingerprint = (doc.info as { fingerprint?: string }).fingerprint;

  // 外部跳转请求：新请求覆盖旧请求；视图未就绪时保留为待应用跳转。
  useEffect(() => {
    if (jumpRequest == null) {
      latestJumpRef.current = null;
      return;
    }
    latestJumpRef.current = jumpRequest;
    if (readyRef.current) {
      void applyAnchorRef.current(jumpRequest.anchor, jumpRequest.nonce);
    } else {
      pendingJumpRef.current = { anchor: jumpRequest.anchor, nonce: jumpRequest.nonce };
    }
  }, [jumpRequest]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    cancelledRef.current = false;
    readyRef.current = false;
    pendingJumpRef.current = null;
    locationRef.current = null;
    noticeSetRef.current = new Set();
    partialRef.current = false;
    setPartial(false);

    let viewer: OfficeViewerLike | null = null;
    let hiddenSlides: number[] = [];
    let readyResolve: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });

    const docKind: OfficeDocKind = kind === "pptx" ? "pptx" : kind === "xlsx" ? "xlsx" : "docx";
    const record = progressStore.get(doc.info.path);

    const notify = (message: string) => {
      if (!message || noticeSetRef.current.has(message)) return;
      noticeSetRef.current.add(message);
      callbacksRef.current.onNotice?.(message);
    };

    const markPartial = (message: string) => {
      partialRef.current = true;
      setPartial(true);
      callbacksRef.current.onPartial?.(true, message);
      notify(message);
    };

    const currentCtx = (): OfficeContext => ({
      kind: docKind,
      pageCount: viewer?.pageCount,
      slideCount: viewer?.slideCount,
      sheetNames: viewer?.sheetNames ? [...viewer.sheetNames] : undefined,
      hiddenSlides: hiddenSlides.length ? [...hiddenSlides] : undefined,
      fingerprint,
    });

    const emitLocation = (loc: OfficeLocation | null) => {
      locationRef.current = loc;
      callbacksRef.current.onLocationChange?.(loc);
    };

    const scheduleSave = (loc: OfficeLocation) => {
      if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        if (cancelledRef.current) return;
        progressStore.patch(doc.info.path, {
          ...progressPatchFromLocation(loc, fingerprint),
          at: Date.now(),
        });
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

    /** 等待 XLSX 选区落到目标单元格；超时后不阻塞后续流程。 */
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
      if (loc.kind === "docx") {
        v.scrollToPage?.(loc.page, { behavior: "auto" });
      } else if (loc.kind === "pptx") {
        v.scrollToSlide?.(loc.slide, { behavior: "auto" });
      } else {
        const names = v.sheetNames ?? [];
        const idx = names.indexOf(loc.sheet);
        if (idx >= 0) {
          await v.goToSheet?.(idx);
          if (loc.cell) {
            await v.scrollToCell?.(loc.cell, { align: "center" });
            try {
              v.setSelection?.(loc.cell);
            } catch {
              /* 选区 API 不可用时至少保持单元格可见 */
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
      // 过期跳转：旧请求晚于新请求返回时直接作废。
      if (nonce !== undefined && latestJumpRef.current && nonce !== latestJumpRef.current.nonce) return;
      const validation = validateAnchor(anchor, currentCtx());
      if (validation.status !== "valid") {
        if (validation.message) notify(validation.message);
        return;
      }
      const loc = validation.location;
      if (!loc) return;
      await applyLocation(loc);
    };
    applyAnchorRef.current = applyAnchor;

    (async () => {
      try {
        const bytes = await api.readBytes(doc);
        if (cancelledRef.current) return;
        // 渲染器 load() 可能把传入的 ArrayBuffer transfer 走；隐藏页解析要用独立副本。
        const hiddenBytes = docKind === "pptx" ? new Uint8Array(bytes).slice() : null;
        host.innerHTML = "";
        setLoading(true);

        if (docKind === "docx") {
          const { DocxScrollViewer } = await import("@silurus/ooxml/docx");
          const v = new DocxScrollViewer(host, {
            background: "transparent",
            gap: 24,
            paddingTop: 16,
            pageShadow: "0 18px 44px -20px rgba(0,0,0,.75), 0 0 0 1px rgba(255,255,255,.06)",
            onVisiblePageChange: (topIndex) => handleVisible({ kind: "docx", page: topIndex }),
            onError: (err) => markPartial(errorMessage(err)),
            onPartFailure: (f) => markPartial(`部分内容未能加载：${f?.message ?? "未知原因"}`),
          });
          viewer = v as unknown as OfficeViewerLike;
          await v.load(bytes);
          await v.waitUntilLayoutComplete?.();
        } else if (docKind === "pptx") {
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
          // XLSX 以 onReady 作为就绪信号；兜底等待一次事件循环，避免空视图。
          await Promise.race([readyPromise, new Promise((r) => window.setTimeout(r, 200))]);
        }

        if (cancelledRef.current) return;
        viewerRef.current = viewer;
        readyRef.current = true;
        callbacksRef.current.onContext?.(currentCtx());

        // 优先应用外部书签跳转；其次恢复上次阅读位置；都无效时上报初始位置。
        const pending = pendingJumpRef.current;
        let applied = false;
        if (pending) {
          await applyAnchor(pending.anchor, pending.nonce);
          applied = true;
        } else {
          const restore = restoreTargetFromRecord(record, docKind, currentCtx());
          if (restore.status === "valid" && restore.location) {
            await applyAnchor(anchorFromLocation(restore.location, fingerprint));
            applied = true;
          } else if (restore.message) {
            notify(restore.message);
          }
        }

        if (!applied) {
          const init = initialLocation(docKind, viewer?.sheetNames?.[0]);
          // XLSX 连工作表名都拿不到时先不构成位置，等待首条 onSheetChange 上报。
          if (init.kind !== "xlsx" || init.sheet) {
            await applyLocation(init);
          }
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

  return (
    <div className={`office-view ${active ? "" : "is-hidden"}`}>
      <div className="office-host" ref={hostRef} />
      {partial ? (
        <div className="office-partial-notice" data-testid="office-partial-notice" role="status">
          <span>部分内容未能完整加载，可能存在缺失。</span>
        </div>
      ) : null}
      {loading ? (
        <div className="office-loading" role="status">
          <span className="spinner" />
          <span>正在排版…</span>
        </div>
      ) : null}
    </div>
  );
}
