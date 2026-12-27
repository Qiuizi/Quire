import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  type DocHandle,
  type MarkdownHtml,
  TEXT_ENCODINGS,
  api,
  errorMessage,
  isTauri,
  kindMeta,
} from "../platform";
import {
  type FitMode,
  clampScale,
  computeFitScale,
  pickCurrentPage,
  roundScale,
} from "../lib/pdfMath";
import { pdfRender } from "../pdf/pdfRender";
import PdfView, { type PdfSearchHighlight } from "./PdfView";
import { clearPdfTextCache, loadPdfPageText } from "../pdf/pdfTextCache";
import { searchPages, type SearchHit } from "../pdf/pdfTextSearch";
import OfficeView, { type OfficeJumpRequest } from "./OfficeView";
import {
  anchorFromLocation,
  describeLocation as describeOfficeLocation,
  validateAnchor,
  type OfficeContext,
  type OfficeDocKind,
  type OfficeLocation,
} from "../lib/officePosition";
import { ReaderTitlebar } from "../components/Titlebar";
import { SidebarBrand, LakeScene } from "../components/Sidebar";
import {
  IconArrowLeft,
  IconArrowRight,
  IconBookmark,
  IconBookmarkFilled,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconHome,
  IconList,
  IconMinus,
  IconMore,
  IconMoon,
  IconOpenFile,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconStar,
  IconStarFilled,
  IconSun,
} from "../components/icons";
import {
  type Bookmark,
  type BookmarkAnchor,
  addBookmark,
  findBookmarkAt,
  moveBookmark,
  removeBookmark,
  useBookmarks,
} from "../lib/bookmarks";
import { FONT_SIZE_MAX, FONT_SIZE_MIN, updatePrefs, usePrefs } from "../lib/prefs";
import { useTheme } from "../lib/theme";
import { isFavorite, toggleFavorite, useFavorites } from "../lib/favorites";
import {
  beginImageThumbTask,
  buildTextThumbFromMarkdown,
  buildTextThumbFromPlain,
  cancelImageThumbTasks,
  downscaleImage,
  isImageThumbTaskCurrent,
  registerImageThumb,
  registerTextThumb,
} from "../lib/thumbnails";
import {
  getProgress as loadProgress,
  saveProgress,
  type ProgressRecord as StoredProgress,
} from "../lib/progress";
import { PopupShell } from "./Popup";

type Props = {
  tabId: string;
  doc: DocHandle;
  active: boolean;
  /** 同一标签重新打开 / 重试时递增，强制重新读取快照。 */
  nonce: number;
  onPresented: (tabId: string) => void;
  onFailed: (tabId: string, message: string) => void;
  onPickFile: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
  onProgress: (tabId: string, position: string) => void;
  tabs: { id: string; name: string; kind: string; path: string }[];
  activeTabId: string | null;
  onHome: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
};

/* 阅读进度持久化统一在 lib/progress.ts（独立 quire.progress.v1，带未保存/读取受阻/损坏状态）。 */

/* ------------------------------------------------------------------ */
/* 文档内查找（Markdown / TXT）：在文本节点上包 <mark>，关闭时还原         */
/* ------------------------------------------------------------------ */

function clearFindMarks(container: HTMLElement): void {
  container.querySelectorAll("mark.find-hit").forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    m.replaceWith(document.createTextNode(m.textContent ?? ""));
    parent.normalize();
  });
}

function highlightMatches(container: HTMLElement, query: string, limit: number): HTMLElement[] {
  clearFindMarks(container);
  const q = query;
  if (!q.trim()) return [];
  const needle = q.toLowerCase();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    if (!n.data || !n.parentElement) continue;
    if (n.parentElement.closest("mark.find-hit")) continue;
    textNodes.push(n);
  }
  const allMarks: HTMLElement[] = [];
  for (const node of textNodes) {
    if (allMarks.length >= limit) break;
    const lower = node.data.toLowerCase();
    const ranges: [number, number][] = [];
    let from = 0;
    while (allMarks.length + ranges.length < limit) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      ranges.push([idx, idx + needle.length]);
      from = idx + Math.max(1, needle.length);
    }
    if (ranges.length === 0) continue;
    let current: Text = node;
    const local: HTMLElement[] = [];
    for (let i = ranges.length - 1; i >= 0; i--) {
      const [s, e] = ranges[i];
      if (e > current.data.length) continue;
      current.splitText(e);
      const mid = current.splitText(s);
      const mark = document.createElement("mark");
      mark.className = "find-hit";
      mark.dataset.find = "1";
      mid.replaceWith(mark);
      mark.appendChild(mid);
      local.push(mark);
    }
    local.reverse();
    allMarks.push(...local);
  }
  return allMarks;
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** 目录二级项已单独渲染强调色编号（01/02…），标题里自带的同名序号不重复展示。 */
function stripHeadingNumber(title: string): string {
  const stripped = title.replace(/^\s*\d{1,2}\s*(?:[.、:：\-–—]\s*|\s+)/, "").trim();
  return stripped || title;
}

/** 同名标题的书签展示标题加上所属二级章节限定，保证两份「小结」可独立识别。 */
function bookmarkTitleForHeading(
  outline: { id?: string; title: string; level: number }[],
  id: string | null | undefined,
): string {
  if (!id) return "";
  const idx = outline.findIndex((n) => n.id === id);
  if (idx < 0) return "";
  const base = stripHeadingNumber(outline[idx].title);
  const dup = outline.filter((n) => stripHeadingNumber(n.title) === base).length > 1;
  if (!dup) return base;
  let n2 = 0;
  let parent = "";
  for (let i = 0; i <= idx; i++) {
    const n = outline[i];
    if (n.level === 2) {
      n2 += 1;
      if (i < idx) parent = `${String(n2).padStart(2, "0")} ${stripHeadingNumber(n.title)}`;
    }
  }
  return parent ? `${base} · ${parent}` : base;
}

/* ------------------------------------------------------------------ */
/* Reader                                                              */
/* ------------------------------------------------------------------ */

export default function Reader({
  tabId,
  doc,
  active,
  nonce,
  onPresented: notifyPresented,
  onFailed: notifyFailed,
  onPickFile,
  onOpenSettings,
  onToast,
  onProgress: notifyProgress,
  tabs,
  activeTabId,
  onHome,
  onSelectTab,
  onCloseTab,
  onBack,
  onForward,
  canBack,
  canForward,
}: Props) {
  const onPresented = useCallback(() => notifyPresented(tabId), [notifyPresented, tabId]);
  const onFailed = useCallback((message: string) => notifyFailed(tabId, message), [notifyFailed, tabId]);
  const onProgress = useCallback((position: string) => notifyProgress(tabId, position), [notifyProgress, tabId]);

  const info = doc.info;
  const kind = info.kind;
  const meta = kindMeta(kind);
  const isPdf = kind === "pdf";
  const isMd = kind === "md";
  const isTxt = kind === "txt";
  const isOffice = kind === "docx" || kind === "pptx" || kind === "xlsx";
  const officeKind: OfficeDocKind | null = isOffice ? (kind as OfficeDocKind) : null;
  const supported = isPdf || isMd || isTxt || isOffice;
  const preview = !isTauri;

  const sizes = useMemo(() => doc.pageSizes ?? [], [doc.pageSizes]);
  const total = isPdf ? (info.pages ?? sizes.length) : 0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const txtRef = useRef<HTMLPreElement>(null);
  const pageInputRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const aaTriggerRef = useRef<HTMLButtonElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const sideBodyRef = useRef<HTMLDivElement>(null);
  const sideUserActiveUntilRef = useRef(0);

  /* ---------------- 主题 / 偏好 ---------------- */
  const { pref, resolved, setPref, toggle } = useTheme();
  const prefs = usePrefs();
  useFavorites();
  const favHere = isFavorite(info.path);

  /* ---------------- 侧栏 ---------------- */
  const wideLayout = () => (typeof window === "undefined" ? true : window.innerWidth >= 1080);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (kind === "pdf") return wideLayout();
    if (kind === "md") return wideLayout();
    return false;
  });
  const [sideTab, setSideTab] = useState<"outline" | "bookmarks">("outline");
  const sidebarTouchedRef = useRef(false);
  const setSidebar = useCallback((open: boolean, touched = true) => {
    if (touched) sidebarTouchedRef.current = true;
    setSidebarOpen(open);
  }, []);
  const sideTabRefs = useRef<{ outline: HTMLButtonElement | null; bookmarks: HTMLButtonElement | null }>({
    outline: null,
    bookmarks: null,
  });

  /* ---------------- PDF 状态 ---------------- */
  const initialSavedRaw = useMemo(() => loadProgress(info.path), []); // eslint-disable-line react-hooks/exhaustive-deps
  const initialChanged = !!(initialSavedRaw?.fingerprint && info.fingerprint && initialSavedRaw.fingerprint !== info.fingerprint);
  const initialSaved = useMemo(
    () => (initialChanged ? { fit: initialSavedRaw?.fit, scale: initialSavedRaw?.scale } : initialSavedRaw),
    [initialSavedRaw, initialChanged],
  );
  const [positionNotice, setPositionNotice] = useState<string | null>(() =>
    initialChanged ? "原文件内容已变化，上次的阅读位置可能已失效，已从开头打开。" : null,
  );
  const [fit, setFit] = useState<FitMode>(() => initialSaved?.fit ?? "width");
  const [scale, setScale] = useState<number>(() =>
    initialSaved && initialSaved.fit === "custom" && initialSaved.scale ? clampScale(initialSaved.scale) : 1,
  );
  const [page, setPage] = useState(0);
  const [pageFrac, setPageFrac] = useState(0);
  const [pageInput, setPageInput] = useState("1");
  const [initialPage, setInitialPage] = useState(() => initialSaved?.page ?? 0);
  const [jumpSignal, setJumpSignal] = useState<{ page: number; nonce: number; frac?: number } | null>(null);
  const [vp, setVp] = useState({ width: 0, height: 0 });
  const vpRef = useRef(vp);
  vpRef.current = vp;
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const pageRef = useRef(0);
  const restoreDoneRef = useRef(false);
  const savedPageRef = useRef(initialSaved?.page ?? 0);
  const pendingAnchorRef = useRef<{
    page: number;
    fracX: number;
    fracY: number;
    offX: number;
    offY: number;
  } | null>(null);
  const pageInputFocusedRef = useRef(false);
  const anchorRafRef = useRef<number | null>(null);

  /* ---------------- Markdown / TXT 状态 ---------------- */
  const [md, setMd] = useState<MarkdownHtml | null>(null);
  const [txt, setTxt] = useState<string | null>(null);
  const [textMeta, setTextMeta] = useState<{ encoding: string; encodingLabel: string; certain: boolean } | null>(null);
  const [encoding, setEncoding] = useState<string | null>(null); // null = 自动识别
  const [loading, setLoading] = useState(false);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const activeHeadingRef = useRef<string | null>(null);
  /** 显式导航（点目录/书签/文内链接）后锁定目标：scrollTop 未被真正改动前不被 72px 基线覆盖。 */
  const pinnedHeadingRef = useRef<{ id: string; scrollTop: number } | null>(null);
  const [linkPrompt, setLinkPrompt] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ images: number; links: number } | null>(null);
  const restoredScrollForRef = useRef<string>("");
  const lastPctRef = useRef(-1);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const currentFracRef = useRef(0);
  const currentPageFracRef = useRef(0);
  const [pct, setPct] = useState(0);

  /* ---------------- Office 状态 ---------------- */
  const [officeLoc, setOfficeLoc] = useState<OfficeLocation | null>(null);
  const [officeCtx, setOfficeCtx] = useState<OfficeContext | null>(null);
  const [officeJump, setOfficeJump] = useState<OfficeJumpRequest | null>(null);
  const officeJumpNonceRef = useRef(0);

  /* ---------------- 查找状态 ---------------- */
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [findCount, setFindCount] = useState(0);
  const findMarksRef = useRef<HTMLElement[]>([]);
  const [findComposing, setFindComposing] = useState(false);
  const findComposingRef = useRef(false);

  /* ---------------- PDF 查找状态 ---------------- */
  type PdfFindStatus = "idle" | "loading" | "ready" | "no-results" | "no-text" | "error";
  interface PdfFindState {
    status: PdfFindStatus;
    hits: SearchHit[];
    active: number;
    query: string;
    runId: number;
    scanned: number;
    textPages: number;
    failed: number;
  }
  const PDF_FIND_IDLE: PdfFindState = { status: "idle", hits: [], active: -1, query: "", runId: 0, scanned: 0, textPages: 0, failed: 0 };
  const [pdfFind, setPdfFind] = useState<PdfFindState>(PDF_FIND_IDLE);
  const pdfFindRunRef = useRef(0);
  const pdfFindActiveKeyRef = useRef<string | null>(null);
  const pdfTextHeightsRef = useRef<Map<number, number>>(new Map());
  const pdfHitKey = (h: { page: number; lineIndex: number; start: number }) => `${h.page}:${h.lineIndex}:${h.start}`;

  /* ---------------- 浮层状态 ---------------- */
  const [aaOpen, setAaOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  /* ---------------- 书签 ---------------- */
  const bookmarks = useBookmarks(info.path);

  /* ---------------- 每次换快照（doc.docId / nonce）重置 ---------------- */
  useEffect(() => {
    sidebarTouchedRef.current = false;
    setSidebarOpen((isPdf || isMd) && wideLayout());
    setSideTab("outline");
    setLinkPrompt(null);
    setBlocked(null);
    setFindOpen(false);
    setFindQuery("");
    setFindCount(0);
    setFindIndex(0);
    pdfFindRunRef.current += 1;
    pdfFindActiveKeyRef.current = null;
    pdfTextHeightsRef.current = new Map();
    setPdfFind(PDF_FIND_IDLE);
    setFindComposing(false);
    findComposingRef.current = false;
    setActiveHeading(null);
    activeHeadingRef.current = null;
    pinnedHeadingRef.current = null;
    setInitialPage(0);
    setJumpSignal(null);
    setOfficeLoc(null);
    setOfficeCtx(null);
    setOfficeJump(null);
    setPositionNotice(null);
    setAaOpen(false);
    setMoreOpen(false);
    pdfReadyReset();
  }, [doc.docId, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  function pdfReadyReset() {
    const rawSaved = loadProgress(info.path);
    const changed = !!(rawSaved?.fingerprint && info.fingerprint && rawSaved.fingerprint !== info.fingerprint);
    const saved = changed ? { fit: rawSaved?.fit, scale: rawSaved?.scale } : rawSaved;
    restoreDoneRef.current = false;
    savedPageRef.current = saved?.page ?? 0;
    if (isPdf) {
      setPositionNotice(
        changed
          ? `原文件内容已变化，上次的第 ${(rawSaved?.page ?? 0) + 1} 页可能已失效，已从第 1 页打开。`
          : null,
      );
    }
    pendingAnchorRef.current = null;
    if (anchorRafRef.current != null) {
      cancelAnimationFrame(anchorRafRef.current);
      anchorRafRef.current = null;
    }
    const mode: FitMode = saved?.fit ?? "width";
    setFit(mode);
    fitRef.current = mode;
    let initScale = saved && saved.fit === "custom" && saved.scale ? clampScale(saved.scale) : 1;
    // 同一路径重新打开（首页续读卡、二启同文件）会换新快照：重置状态时直接按当前视口和
    // 新快照页尺寸算好适配缩放，避免退回 100% 后因依赖未变而停在错误倍率（宽/整页模式）。
    if (mode !== "custom" && sizes.length > 0 && vpRef.current.width > 0 && vpRef.current.height > 0) {
      const savedPage = Math.min(Math.max(saved?.page ?? 0, 0), Math.max(0, sizes.length - 1));
      initScale = computeFitScale(mode, sizes, mode === "page" ? savedPage : 0, vpRef.current);
    }
    scaleRef.current = initScale;
    setScale(initScale);
    pageRef.current = 0;
    currentPageFracRef.current = 0;
    setPage(0);
    setPageFrac(0);
    setPageInput("1");
    setInitialPage(saved?.page ?? 0);
    lastPctRef.current = -1;
  }

  /* ================================================================ */
  /* PDF：视口尺寸、适配缩放、锚点、跳页、判页、进度                       */
  /* ================================================================ */

  useEffect(() => {
    if (!isPdf) return;
    const root = scrollRef.current;
    if (!root) return;
    const update = () => {
      const w = root.clientWidth;
      const h = root.clientHeight;
      setVp((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(root);
    return () => ro.disconnect();
  }, [isPdf, doc.docId]);

  const captureAnchor = useCallback((clientX?: number, clientY?: number) => {
    const root = scrollRef.current;
    if (!root) {
      pendingAnchorRef.current = null;
      return;
    }
    const rr = root.getBoundingClientRect();
    const ax = clientX ?? rr.left + rr.width / 2;
    const ay = clientY ?? rr.top + rr.height / 2;
    let els = Array.from(root.querySelectorAll<HTMLElement>(".pdf-sheet[data-sheet-page]"));
    let attr: "sheetPage" | "page" = "sheetPage";
    if (els.length === 0) {
      els = Array.from(root.querySelectorAll<HTMLElement>(".pdf-page"));
      attr = "page";
    }
    if (els.length === 0) {
      pendingAnchorRef.current = null;
      return;
    }
    let target: HTMLElement | null = null;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && ay >= r.top && ay <= r.bottom) {
        target = el;
        break;
      }
    }
    if (!target) {
      let best = Infinity;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        const d = ay < r.top ? r.top - ay : ay > r.bottom ? ay - r.bottom : 0;
        if (d < best) {
          best = d;
          target = el;
        }
      }
    }
    if (!target) {
      pendingAnchorRef.current = null;
      return;
    }
    const r = target.getBoundingClientRect();
    pendingAnchorRef.current = {
      page: Number(target.dataset[attr] ?? 0),
      fracX: Math.min(1, Math.max(0, (ax - r.left) / Math.max(1, r.width))),
      fracY: Math.min(1, Math.max(0, (ay - r.top) / Math.max(1, r.height))),
      offX: ax - rr.left,
      offY: ay - rr.top,
    };
  }, []);

  /** 应用新缩放：记录锚点 → 作废旧渲染任务 → 更新缩放。 */
  const applyScale = useCallback(
    (nextRaw: number, opts?: { anchorX?: number; anchorY?: number; keepFit?: boolean; noAnchor?: boolean }) => {
      const next = clampScale(roundScale(nextRaw));
      if (opts?.noAnchor) {
        pendingAnchorRef.current = null;
        if (anchorRafRef.current != null) cancelAnimationFrame(anchorRafRef.current);
        anchorRafRef.current = null;
      }
      if (Math.abs(next - scaleRef.current) < 0.004) {
        if (!opts?.keepFit) setFit("custom");
        return;
      }
      if (!opts?.noAnchor) captureAnchor(opts?.anchorX, opts?.anchorY);
      pdfRender.invalidate(doc.docId);
      scaleRef.current = next;
      setScale(next);
      if (!opts?.keepFit) setFit("custom");
    },
    [captureAnchor, doc.docId],
  );

  const chooseFit = useCallback(
    (mode: FitMode) => {
      if (!isPdf || sizes.length === 0) return;
      setFit(mode);
      fitRef.current = mode;
      const target = computeFitScale(mode, sizes, mode === "page" ? pageRef.current : 0, vpRef.current);
      if (mode === "page") {
        // 整页：不保留任意锚点偏移，直接让当前页顶边对齐并保证四边可见
        const cur = Math.min(Math.max(pageRef.current, 0), total - 1);
        applyScale(target, { keepFit: true, noAnchor: true });
        pageRef.current = cur;
        setJumpSignal({ page: cur, nonce: Date.now() });
      } else {
        applyScale(target, { keepFit: true });
      }
    },
    [applyScale, isPdf, sizes, total],
  );

  const zoomBy = useCallback(
    (factor: number, anchor?: { x: number; y: number }) => {
      applyScale(scaleRef.current * factor, anchor ? { anchorX: anchor.x, anchorY: anchor.y } : undefined);
    },
    [applyScale],
  );

  // 适配模式：视口尺寸 / 当前页（整页模式）变化时重算缩放
  useLayoutEffect(() => {
    if (!isPdf || vp.width <= 0 || vp.height <= 0 || sizes.length === 0) return;
    if (fit === "custom") return;
    const target = computeFitScale(fit, sizes, fit === "page" ? pageRef.current : 0, vp);
    if (Math.abs(target - scaleRef.current) > 0.004) {
      // 首次进入（还没恢复进度）时保持页面顶部对齐；此后重排/改适配才做锚点补偿，
      // 否则打开文档时初始适配会把第 1 页居中的位置算成锚点、一进门就滚到第 2 页。
      if (restoreDoneRef.current) captureAnchor();
      pdfRender.invalidate(doc.docId);
      scaleRef.current = target;
      setScale(target);
    }
  }, [isPdf, vp.width, vp.height, sizes, fit, page, doc.docId, captureAnchor]);

  /** 以最终可见布局为准同步 PDF 当前页、页内相对点与所有依赖它们的 UI 状态。 */
  const syncPdfPosition = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>(".pdf-page"));
    if (els.length === 0) return;
    const rr = root.getBoundingClientRect();
    const rects = els.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const next = pickCurrentPage(
      rects,
      { top: rr.top, bottom: rr.bottom },
      { top: root.scrollTop, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight },
    );
    const clamped = Math.min(Math.max(next, 0), els.length - 1);
    const sheet = els[clamped].querySelector<HTMLElement>(".pdf-sheet") ?? els[clamped];
    const sr = sheet.getBoundingClientRect();
    const frac = clamp01((rr.top + rr.height / 2 - sr.top) / Math.max(1, sr.height));
    if (clamped !== pageRef.current) {
      pageRef.current = clamped;
      setPage(clamped);
    }
    currentPageFracRef.current = frac;
    setPageFrac((prev) => (Math.abs(prev - frac) < 0.002 ? prev : frac));
  }, []);

  const onPdfJumpApplied = useCallback(() => {
    syncPdfPosition();
    requestAnimationFrame(() => syncPdfPosition());
  }, [syncPdfPosition]);

  // 缩放后的锚点补偿：等目标页的宽高真正变成新倍率对应尺寸后再恢复屏幕上的同一点。
  // 不依赖固定延时；最多等待 16 帧，超时才用当前已生效的布局做最后补偿。
  useLayoutEffect(() => {
    if (!isPdf) return;
    const a = pendingAnchorRef.current;
    if (!a) return;
    const root = scrollRef.current;
    if (!root) {
      pendingAnchorRef.current = null;
      return;
    }
    if (anchorRafRef.current != null) cancelAnimationFrame(anchorRafRef.current);
    anchorRafRef.current = null;
    let cancelled = false;
    let attempts = 0;
    let settleRaf = 0;
    const expectedDims = () => {
      const dims = sizes[a.page] ?? sizes[0];
      if (!dims) return null;
      const s = scaleRef.current;
      return { w: Math.max(1, Math.round(dims.width * s)), h: Math.max(1, Math.round(dims.height * s)) };
    };
    const apply = () => {
      anchorRafRef.current = null;
      if (cancelled || pendingAnchorRef.current !== a) return;
      const sheet = root.querySelector<HTMLElement>(`.pdf-sheet[data-sheet-page="${a.page}"]`);
      if (!sheet) {
        pendingAnchorRef.current = null;
        return;
      }
      const r = sheet.getBoundingClientRect();
      const exp = expectedDims();
      const sizeReady = !exp || (Math.abs(r.width - exp.w) <= 1.5 && Math.abs(r.height - exp.h) <= 1.5);
      if (!sizeReady && attempts < 16) {
        attempts += 1;
        anchorRafRef.current = requestAnimationFrame(apply);
        return;
      }
      const rr = root.getBoundingClientRect();
      const deltaY = r.top + a.fracY * r.height - (rr.top + a.offY);
      const deltaX = r.left + a.fracX * r.width - (rr.left + a.offX);
      root.scrollTop += deltaY;
      root.scrollLeft += deltaX;
      pendingAnchorRef.current = null;
      syncPdfPosition();
      settleRaf = requestAnimationFrame(() => {
        if (!cancelled) syncPdfPosition();
      });
    };
    apply();
    return () => {
      cancelled = true;
      if (anchorRafRef.current != null) {
        cancelAnimationFrame(anchorRafRef.current);
        anchorRafRef.current = null;
      }
      if (settleRaf) cancelAnimationFrame(settleRaf);
    };
  }, [scale, isPdf, sizes, syncPdfPosition]);

  const goToPage = useCallback(
    (target: number, frac?: number) => {
      if (!isPdf || total <= 0) return;
      const t = Math.min(Math.max(Math.round(target), 0), total - 1);
      if (fitRef.current === "page" && sizes.length > 0 && vpRef.current.width > 0) {
        const targetScale = computeFitScale("page", sizes, t, vpRef.current);
        if (Math.abs(targetScale - scaleRef.current) > 0.004) {
          pdfRender.invalidate(doc.docId);
          scaleRef.current = targetScale;
          setScale(targetScale);
        }
      }
      pageRef.current = t;
      setPage(t);
      setPageInput(String(t + 1));
      setJumpSignal(frac != null ? { page: t, nonce: Date.now() + Math.random(), frac } : { page: t, nonce: Date.now() + Math.random() });
    },
    [doc.docId, isPdf, sizes, total],
  );

  // 恢复上次进度：先按保存的页码算好首次适配缩放，再跳页
  useEffect(() => {
    if (!isPdf || restoreDoneRef.current || total <= 0 || vp.width <= 0) return;
    const saved = Math.min(Math.max(savedPageRef.current, 0), total - 1);
    if (fit !== "custom" && sizes.length > 0) {
      const target = computeFitScale(fit, sizes, fit === "page" ? saved : 0, vp);
      if (Math.abs(target - scale) > 0.004) {
        pageRef.current = saved;
        scaleRef.current = target;
        pdfRender.invalidate(doc.docId);
        setScale(target);
        return; // 等适配缩放生效后再恢复跳页
      }
    }
    restoreDoneRef.current = true;
    pageRef.current = saved;
    setInitialPage(saved);
    setPage(saved);
    setPageInput(String(saved + 1));
    setJumpSignal({ page: saved, nonce: Date.now() + Math.random() });
    requestAnimationFrame(() => {
      onProgress(`第 ${saved + 1} / ${total} 页`);
    });
  }, [isPdf, vp, scale, fit, sizes, total, doc.docId]);

  // 页码输入框跟随当前页（聚焦编辑时不覆盖）
  useEffect(() => {
    if (isPdf && !pageInputFocusedRef.current) setPageInput(String(page + 1));
  }, [page, isPdf]);

  // 进度持久化（只在恢复完成后写）
  useEffect(() => {
    if (!isPdf || total <= 0 || !restoreDoneRef.current) return;
    if (page !== pageRef.current) return; // 等待恢复跳页的状态同步，避免把旧页码写回去
    saveProgress(info.path, { page, pageFrac, scale, fit, fingerprint: info.fingerprint, at: Date.now() });
    onProgress(`第 ${page + 1} / ${total} 页`);
  }, [isPdf, page, pageFrac, scale, fit, total, info.path, info.fingerprint, onProgress]);

  const focusPageInput = useCallback(() => {
    const input = pageInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const submitPageJump = (e?: { preventDefault?: () => void }) => {
    e?.preventDefault?.();
    const n = Number.parseInt(pageInput.trim(), 10);
    if (Number.isFinite(n) && n >= 1 && n <= total) {
      goToPage(n - 1);
      const cur = n - 1;
      setPageInput(String(cur + 1));
    } else {
      setPageInput(String(pageRef.current + 1));
      onToast(`页码需要在 1 到 ${total} 之间`);
    }
  };

  /* ================================================================ */
  /* Markdown / TXT：读文本、渲染、拦截远程资源、恢复滚动、查找            */
  /* ================================================================ */

  useEffect(() => {
    if (!isMd && !isTxt) return;
    let cancelled = false;
    setLoading(true);
    setMd(null);
    setTxt(null);
    setTextMeta(null);
    setBlocked(null);
    (async () => {
      try {
        const res = await api.readText(doc, encoding ?? undefined);
        if (cancelled) return;
        setTextMeta({ encoding: res.encoding, encodingLabel: res.encodingLabel, certain: res.certain });
        if (isTxt) {
          setTxt(res.text);
          setLoading(false);
          return;
        }
        const html = await api.markdownHtml(res.text);
        if (cancelled) return;
        setMd(html);
        setBlocked(html.blockedImages > 0 || html.blockedLinks > 0 ? { images: html.blockedImages, links: html.blockedLinks } : null);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        setLoading(false);
        onFailed(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc.docId, doc.file, kind, encoding, nonce, isMd, isTxt, onFailed]);

  // 内容渲染后：拦截的远程图片换成占位（可显式加载）
  useEffect(() => {
    if (!isMd || !md) return;
    const root = articleRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLImageElement>("img[data-remote-src]").forEach((img) => {
      const src = img.getAttribute("data-remote-src") ?? "";
      const alt = img.getAttribute("alt") ?? "";
      const ph = document.createElement("span");
      ph.className = "remote-img";
      ph.setAttribute("role", "group");
      const text = document.createElement("span");
      text.className = "remote-img-text";
      text.textContent = `已阻止远程图片${alt ? `（${alt}）` : ""}：离线模式默认不联网加载`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "仍要加载这张图片";
      btn.addEventListener("click", () => {
        const real = document.createElement("img");
        real.className = "remote-img-loaded";
        real.alt = alt;
        real.referrerPolicy = "no-referrer";
        real.src = src;
        ph.replaceWith(real);
      });
      ph.append(text, btn);
      img.replaceWith(ph);
    });
  }, [md, isMd, doc.docId]);

  // 原文标题自带章节号时，只给开头数字套主题强调色（不改写任何文字、不新增章节）
  useEffect(() => {
    if (!isMd || !md) return;
    const root = articleRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6").forEach((h) => {
      if (h.dataset.numStyled === "1") return;
      const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
      let first = walker.nextNode() as Text | null;
      while (first && !first.data.trim()) first = walker.nextNode() as Text | null;
      if (!first) return;
      const m = /^(\s*\d+(?:\.\d+)*)/.exec(first.data);
      if (!m) return;
      const digits = m[1].trim();
      if (!digits) return;
      const idx = first.data.indexOf(digits);
      const before = first.data.slice(0, idx);
      const after = first.data.slice(idx + digits.length);
      const parent = first.parentNode;
      if (!parent) return;
      const span = document.createElement("span");
      span.className = "h-num";
      span.textContent = digits;
      first.data = before;
      parent.insertBefore(span, first.nextSibling);
      if (after) parent.insertBefore(document.createTextNode(after), span.nextSibling);
      h.dataset.numStyled = "1";
    });
  }, [md, isMd, doc.docId, nonce]);

  const scrollToAnchor = useCallback((id: string) => {
    const root = scrollRef.current;
    const article = articleRef.current;
    if (!root || !article) return;
    const el = article.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!el) return;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const max = Math.max(0, root.scrollHeight - root.clientHeight);
    const target = Math.min(max, Math.max(0, root.scrollTop + (r.top - rr.top) - 20));
    // 显式导航：先锁定目标与期望滚动位置，再滚动；后续 compute 不得用 72px 基线覆盖它
    pinnedHeadingRef.current = { id, scrollTop: target };
    root.scrollTop = target;
    pinnedHeadingRef.current = { id, scrollTop: root.scrollTop };
    activeHeadingRef.current = id;
    setActiveHeading(id);
    const frac = Math.min(1, Math.max(0, root.scrollTop / Math.max(1, max)));
    currentFracRef.current = frac;
    const p = Math.round(frac * 100);
    setPct(p);
    lastPctRef.current = p;
    onProgress(`已读 ${p}%`);
    saveProgress(info.path, { scrollFrac: frac, headingId: id, fingerprint: info.fingerprint, at: Date.now() });
  }, [info.path, info.fingerprint, onProgress]);

  const scrollToFrac = useCallback((frac: number) => {
    const root = scrollRef.current;
    if (!root) return;
    pinnedHeadingRef.current = null;
    const f = clamp01(frac);
    root.scrollTop = f * Math.max(1, root.scrollHeight - root.clientHeight);
  }, []);

  // 内容就绪：恢复上次滚动位置 + 视为“已成功呈现”
  useEffect(() => {
    if (!isMd && !isTxt) return;
    if (loading) return;
    if (isMd && !md) return;
    if (isTxt && txt === null) return;
    const key = `${doc.docId}:${nonce}`;
    if (restoredScrollForRef.current === key) return;
    restoredScrollForRef.current = key;
    // 首次呈现时先高亮第一个标题，避免顶部无选中项（随后的滚动会按实际位置校正）
    if (isMd && md?.outline.length) {
      const firstId = md.outline[0]?.id ?? null;
      if (!activeHeadingRef.current) {
        activeHeadingRef.current = firstId;
        setActiveHeading(firstId);
      }
    }
    const rawSaved = loadProgress(info.path);
    const changed = !!(rawSaved?.fingerprint && info.fingerprint && rawSaved.fingerprint !== info.fingerprint);
    const root = scrollRef.current;
    const savedHeading = !changed && isMd && rawSaved?.headingId && md?.outline.some((n) => n.id === rawSaved.headingId) ? rawSaved.headingId : null;
    if (!changed && isMd && rawSaved?.headingId && !savedHeading && rawSaved.scrollFrac == null) {
      setPositionNotice("上次的标题位置已失效，已从开头打开。");
    } else if (!changed && isMd && rawSaved?.headingId && !savedHeading) {
      setPositionNotice("上次的标题位置已失效，已按上次阅读比例恢复。");
    }
    const frac = changed ? 0 : (rawSaved?.scrollFrac ?? 0);
    if (root && (frac > 0.005 || savedHeading)) {
      requestAnimationFrame(() => {
        const max = Math.max(0, root.scrollHeight - root.clientHeight);
        const target = Math.min(max, Math.max(0, frac * Math.max(1, max)));
        if (savedHeading) {
          pinnedHeadingRef.current = { id: savedHeading, scrollTop: target };
          activeHeadingRef.current = savedHeading;
          setActiveHeading(savedHeading);
        }
        root.scrollTop = target;
      });
    }
    requestAnimationFrame(() => onPresented());
  }, [md, txt, loading, isMd, isTxt, doc.docId, nonce, info.path, onPresented]);

  // 目录默认开合：Markdown 没有标题时自动收起
  useEffect(() => {
    if (!isMd || !md || sidebarTouchedRef.current) return;
    if (md.outline.length === 0) setSidebarOpen(false);
    else if (wideLayout()) setSidebarOpen(true);
  }, [md, isMd]);

  const scrollToAnchorRef = useRef(scrollToAnchor);
  scrollToAnchorRef.current = scrollToAnchor;

  // 滚动：PDF 判页；MD/TXT 记录阅读百分比、当前标题与滚动位置
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let raf = 0;
    const compute = () => {
      raf = 0;
      if (isPdf) {
        syncPdfPosition();
        return;
      }
      if (!isMd && !isTxt) return;
      if (isMd && md && articleRef.current) {
        // 显式导航锁定：字号/行距/主题重排导致的滚动锚定不解除；只有用户真正滚动（wheel/touch/
        // 滚动条/滚动键）或查找定位才解除 pin，见下方 releasePin 监听与 focusMark。
        const pin = pinnedHeadingRef.current;
        if (pin) {
          pin.scrollTop = root.scrollTop;
          if (activeHeadingRef.current !== pin.id) {
            activeHeadingRef.current = pin.id;
            setActiveHeading(pin.id);
          }
        } else {
          const rr = root.getBoundingClientRect();
          // 判定“当前所在标题”的基线：略低于视口顶部即可。
          const line = rr.top + 72;
          let cur: string | null = null;
          for (const n of md.outline) {
            if (!n.id) continue;
            const el = articleRef.current.querySelector<HTMLElement>(`#${CSS.escape(n.id)}`);
            if (!el) continue;
            if (el.getBoundingClientRect().top <= line) cur = n.id;
            else break;
          }
          if (activeHeadingRef.current !== cur) {
            activeHeadingRef.current = cur;
            setActiveHeading(cur);
          }
        }
      }
      const max = Math.max(1, root.scrollHeight - root.clientHeight);
      const frac = Math.min(1, Math.max(0, root.scrollTop / max));
      currentFracRef.current = frac;
      const p = Math.round(frac * 100);
      setPct(p);
      if (p !== lastPctRef.current) {
        lastPctRef.current = p;
        onProgress(`已读 ${p}%`);
      }
      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
      const headingAtSave = activeHeadingRef.current;
      scrollSaveTimerRef.current = window.setTimeout(() => {
        saveProgress(info.path, { scrollFrac: frac, headingId: isMd ? headingAtSave ?? undefined : undefined, fingerprint: info.fingerprint, at: Date.now() });
      }, 350);
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(compute);
    };
    const releasePin = () => {
      if (pinnedHeadingRef.current) pinnedHeadingRef.current = null;
    };
    const onRootPointerDown = (e: PointerEvent) => {
      // 只有点在滚动容器本身（滚动条/空白边缘）才算用户主动滚动；正文/目录点击不解除
      if (e.target === root && pinnedHeadingRef.current) pinnedHeadingRef.current = null;
    };
    const onScrollKey = (e: KeyboardEvent) => {
      if (!active || !pinnedHeadingRef.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(e.key)) {
        pinnedHeadingRef.current = null;
      }
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", releasePin, { passive: true });
    root.addEventListener("touchmove", releasePin, { passive: true });
    root.addEventListener("pointerdown", onRootPointerDown);
    window.addEventListener("keydown", onScrollKey, true);
    return () => {
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", releasePin);
      root.removeEventListener("touchmove", releasePin);
      root.removeEventListener("pointerdown", onRootPointerDown);
      window.removeEventListener("keydown", onScrollKey, true);
      cancelAnimationFrame(raf);
      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
    };
  }, [isPdf, isMd, isTxt, md, syncPdfPosition, info.path, onProgress, active]);

  /* ---------------- 缩略图登记（会话内，不落盘） ---------------- */

  useEffect(() => {
    if (!isMd || !md) return;
    registerTextThumb(info.path, doc.docId, buildTextThumbFromMarkdown(md.html, md.outline, info.name));
  }, [isMd, md, info.path, doc.docId]);

  useEffect(() => {
    if (!isTxt || txt === null) return;
    registerTextThumb(info.path, doc.docId, buildTextThumbFromPlain(txt, info.name));
  }, [isTxt, txt, info.path, doc.docId]);

  // PDF：复用已渲染的第 1 页位图做缩略图，不新建快照、不重新解析。
  const onPdfPresented = useCallback(() => {
    onPresented();
    const path = info.path;
    const docId = doc.docId;
    const ticket = beginImageThumbTask(path, docId);
    requestAnimationFrame(() => {
      if (!isImageThumbTaskCurrent(ticket)) return;
      const root = scrollRef.current;
      const img = root?.querySelector<HTMLImageElement>('.pdf-page[data-page="0"] img');
      const src = img?.src;
      if (!src) return;
      downscaleImage(src)
        .then((res) => {
          if (!res || !isImageThumbTaskCurrent(ticket)) return;
          registerImageThumb(path, docId, res.dataUrl, { ticket, width: res.width, height: res.height });
        })
        .catch(() => {});
    });
  }, [onPresented, info.path, doc.docId]);

  // 关闭标签/卸载/快照替换时取消该路径在途缩略图任务，旧结果不得回填
  useEffect(() => {
    return () => {
      cancelImageThumbTasks(info.path);
    };
  }, [info.path, doc.docId]);

  /* ================================================================ */
  /* Markdown 外链确认与点击处理                                         */
  /* ================================================================ */

  const onArticleClick = (e: ReactMouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const a = target.closest("a");
    if (!a) return;
    const ext = a.getAttribute("data-external-href");
    const local = a.getAttribute("data-local-href");
    const href = a.getAttribute("href") ?? "";
    if (ext) {
      e.preventDefault();
      setLinkPrompt(ext);
      return;
    }
    if (href.startsWith("#")) {
      e.preventDefault();
      try {
        scrollToAnchor(decodeURIComponent(href.slice(1)));
      } catch {
        scrollToAnchor(href.slice(1));
      }
      return;
    }
    if (local) {
      e.preventDefault();
      onToast("已拦截本地相对链接：Quire 只读、离线，不会打开其他文件或地址");
      return;
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      e.preventDefault();
      setLinkPrompt(href);
      return;
    }
    if (href) {
      e.preventDefault();
      onToast("已拦截这个链接");
    }
  };

  const confirmOpenExternal = async () => {
    if (!linkPrompt) return;
    const url = linkPrompt;
    setLinkPrompt(null);
    try {
      await api.openExternal(url);
    } catch (e) {
      onToast(`打不开这个链接：${errorMessage(e)}`);
    }
  };

  /* ================================================================ */
  /* 查找（Markdown / TXT）                                             */
  /* ================================================================ */

  const focusMark = (index: number) => {
    const marks = findMarksRef.current;
    marks.forEach((m) => m.classList.remove("current"));
    const m = marks[index];
    if (!m) return;
    m.classList.add("current");
    const root = scrollRef.current;
    if (!root) return;
    pinnedHeadingRef.current = null; // 查找定位视为真正滚动，解除显式导航锁定
    const rr = root.getBoundingClientRect();
    const mr = m.getBoundingClientRect();
    root.scrollTop += mr.top - rr.top - root.clientHeight / 2 + mr.height / 2;
  };

  const runFind = (query: string, preferred = 0) => {
    const container = isMd ? articleRef.current : txtRef.current;
    if (!container) {
      findMarksRef.current = [];
      setFindCount(0);
      setFindIndex(0);
      return;
    }
    const marks = highlightMatches(container, query, 500);
    findMarksRef.current = marks;
    setFindCount(marks.length);
    if (marks.length === 0) {
      setFindIndex(0);
      return;
    }
    const idx = ((preferred % marks.length) + marks.length) % marks.length;
    setFindIndex(idx);
    focusMark(idx);
  };

  useEffect(() => {
    if (!findOpen || isPdf || findComposing) return;
    const id = requestAnimationFrame(() => runFind(findQuery, 0));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery, md, txt, isPdf, findComposing]);

  useEffect(() => {
    if (findOpen || isPdf) return;
    const container = isMd ? articleRef.current : txtRef.current;
    if (container) clearFindMarks(container);
    findMarksRef.current = [];
    setFindCount(0);
    setFindIndex(0);
  }, [findOpen, isMd, md, isPdf]);

  useEffect(() => {
    return () => {
      const container = isMd ? articleRef.current : txtRef.current;
      if (container) clearFindMarks(container);
    };
  }, [isMd]);

  const jumpToPdfHit = useCallback(
    (hit: SearchHit) => {
      const h = pdfTextHeightsRef.current.get(hit.page) ?? sizes[hit.page]?.height ?? 792;
      const frac = Math.min(0.94, Math.max(0.06, (hit.rect.y + hit.rect.h / 2) / Math.max(1, h)));
      goToPage(hit.page, frac);
    },
    [goToPage, sizes],
  );

  // PDF 跨页查找：当前页优先，逐页离线提取；新查询 / 切标签 / 关闭会取消旧轮次并丢弃晚到结果。
  useEffect(() => {
    if (!findOpen || !isPdf || !active) {
      if (isPdf && (!findOpen || !active)) {
        pdfFindRunRef.current += 1;
        pdfFindActiveKeyRef.current = null;
        setPdfFind(PDF_FIND_IDLE);
      }
      return;
    }
    if (findComposing) return;
    const q = findQuery.trim();
    const runId = ++pdfFindRunRef.current;
    pdfFindActiveKeyRef.current = null;
    if (!q) {
      setPdfFind({ ...PDF_FIND_IDLE, runId });
      return;
    }
    setPdfFind({ status: "loading", hits: [], active: -1, query: q, runId, scanned: 0, textPages: 0, failed: 0 });
    let cancelled = false;
    const startPage = pageRef.current;
    (async () => {
      const order: number[] = [];
      const n = Math.max(0, total);
      for (let i = 0; i < n; i++) order.push((startPage + i) % n);
      let hits: SearchHit[] = [];
      let scanned = 0;
      let textPages = 0;
      let failed = 0;
      const stale = () => cancelled || pdfFindRunRef.current !== runId;
      for (const pg of order) {
        if (stale()) return;
        let txt = null;
        try {
          txt = await loadPdfPageText(doc, pg);
          if (txt) pdfTextHeightsRef.current.set(pg, txt.height);
        } catch {
          failed += 1;
        }
        if (stale()) return;
        scanned += 1;
        if (txt && txt.items.length > 0) {
          textPages += 1;
          const found = searchPages([txt], q).hits.map((h) => ({ ...h, page: pg }));
          if (found.length > 0) {
            hits = [...hits, ...found].sort(
              (a, b) => a.page - b.page || a.lineIndex - b.lineIndex || a.start - b.start,
            );
            if (!pdfFindActiveKeyRef.current) {
              const pick: SearchHit = found[0];
              pdfFindActiveKeyRef.current = pdfHitKey(pick);
              jumpToPdfHit(pick);
            }
            let active = hits.findIndex((h) => pdfHitKey(h) === pdfFindActiveKeyRef.current);
            if (active < 0) {
              active = 0;
              pdfFindActiveKeyRef.current = pdfHitKey(hits[0]);
            }
            if (!stale()) {
              setPdfFind({ status: "loading", hits, active, query: q, runId, scanned, textPages, failed });
            }
          }
        }
      }
      if (stale()) return;
      const status: PdfFindStatus = hits.length > 0 ? "ready" : textPages === 0 ? (failed > 0 ? "error" : "no-text") : "no-results";
      const active = hits.length > 0 ? Math.max(0, hits.findIndex((h) => pdfHitKey(h) === pdfFindActiveKeyRef.current)) : -1;
      if (active >= 0) pdfFindActiveKeyRef.current = pdfHitKey(hits[active]);
      setPdfFind({ status, hits, active, query: q, runId, scanned, textPages, failed });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery, isPdf, active, doc.docId, nonce, total, findComposing]);

  // 文档快照替换/关闭标签时丢弃该文档的文字缓存与在途查找。
  useEffect(() => {
    return () => {
      pdfFindRunRef.current += 1;
      clearPdfTextCache(doc.docId);
    };
  }, [doc.docId]);

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const closeFind = useCallback(() => {
    pdfFindRunRef.current += 1;
    pdfFindActiveKeyRef.current = null;
    setPdfFind(PDF_FIND_IDLE);
    setFindComposing(false);
    findComposingRef.current = false;
    setFindOpen(false);
    requestAnimationFrame(() => scrollRef.current?.focus());
  }, []);

  const stepPdfFind = (delta: number) => {
    const hits = pdfFind.hits;
    if (hits.length === 0) return;
    const cur = pdfFind.active >= 0 ? pdfFind.active : 0;
    const idx = (((cur + delta) % hits.length) + hits.length) % hits.length;
    pdfFindActiveKeyRef.current = pdfHitKey(hits[idx]);
    setPdfFind((s) => (s.runId === pdfFind.runId ? { ...s, active: idx } : s));
    jumpToPdfHit(hits[idx]);
  };

  const stepFind = (delta: number) => {
    if (isPdf) {
      stepPdfFind(delta);
      return;
    }
    const count = findMarksRef.current.length;
    if (count === 0) return;
    const idx = (((findIndex + delta) % count) + count) % count;
    setFindIndex(idx);
    focusMark(idx);
  };

  const onFindKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || findComposingRef.current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      stepFind(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeFind();
    }
  };

  const findBusy = isPdf ? pdfFind.status === "loading" : false;
  const findHasHits = isPdf ? pdfFind.hits.length > 0 : findCount > 0;
  const findCountText = (() => {
    if (findQuery.trim() === "") return "";
    if (isPdf) {
      switch (pdfFind.status) {
        case "loading":
          return pdfFind.hits.length > 0 ? `检索中… ${pdfFind.hits.length} 处` : "检索中…";
        case "ready":
          return `${pdfFind.active + 1} / ${pdfFind.hits.length}`;
        case "no-results":
          return "没有匹配";
        case "no-text":
          return "没有可提取的文字";
        case "error":
          return "文本提取失败";
        default:
          return "";
      }
    }
    return findCount > 0 ? `${findIndex + 1} / ${findCount}` : "没有匹配";
  })();

  /* ================================================================ */
  /* 书签：添加 / 移除 / 跳转 / 失效判定                                  */
  /* ================================================================ */

  const activeHeadingTitle = useMemo(
    () => md?.outline.find((n) => n.id === activeHeading)?.title,
    [md, activeHeading],
  );
  const qualifiedHeadingTitle = useMemo(
    () => (md ? bookmarkTitleForHeading(md.outline, activeHeading) : ""),
    [md, activeHeading],
  );

  // 单一、可响应的当前锚点：PDF 用 state(page/pageFrac)，MD 用 state(activeHeading)+进度，
  // 书签按钮的图标/aria/标签/点击与书签查找、重新定位全部共用它。
  const handleOfficeLocation = useCallback(
    (loc: OfficeLocation | null) => {
      setOfficeLoc(loc);
      if (loc) onProgress(describeOfficeLocation(loc));
    },
    [onProgress],
  );
  const handleOfficeNotice = useCallback((message: string) => {
    if (message) setPositionNotice(message);
  }, []);
  const handleOfficeContext = useCallback((ctx: OfficeContext) => {
    setOfficeCtx(ctx);
  }, []);

  const buildCurrentAnchor = useCallback((): { anchor: BookmarkAnchor; title: string } => {
    if (isPdf) {
      const pg = page;
      return { anchor: { page: pg, pageFrac, fingerprint: info.fingerprint }, title: `第 ${pg + 1} 页` };
    }
    if (isMd) {
      const headingTitle = activeHeadingTitle ?? undefined;
      return {
        anchor: { headingId: activeHeading ?? undefined, headingTitle, scrollFrac: currentFracRef.current, fingerprint: info.fingerprint },
        title: qualifiedHeadingTitle || headingTitle || `读至 ${pct}%`,
      };
    }
    if (isOffice && officeKind) {
      if (!officeLoc) return { anchor: {}, title: "" };
      return {
        anchor: anchorFromLocation(officeLoc, info.fingerprint),
        title: describeOfficeLocation(officeLoc),
      };
    }
    return { anchor: { scrollFrac: currentFracRef.current, fingerprint: info.fingerprint }, title: `读至 ${pct}%` };
  }, [isPdf, isMd, isOffice, officeKind, officeLoc, page, pageFrac, activeHeading, activeHeadingTitle, qualifiedHeadingTitle, pct, info.fingerprint]);

  const bookmarkHere = useMemo(() => {
    const { anchor } = buildCurrentAnchor();
    if (isOffice && !officeLoc) return false;
    return !!findBookmarkAt(info.path, anchor);
  }, [isOffice, officeLoc, buildCurrentAnchor, info.path, bookmarks, kind]);

  const onToggleBookmark = () => {
    if (isOffice && !officeLoc) {
      onToast("正在确认当前位置，请稍候");
      return;
    }
    const { anchor, title } = buildCurrentAnchor();
    const existing = findBookmarkAt(info.path, anchor);
    if (existing) {
      const persisted = removeBookmark(info.path, existing.id);
      onToast(persisted ? "已移除书签" : "书签已从本次会话移除，但未能写入本地存储");
    } else {
      const saved = addBookmark(info.path, { title, kind, anchor });
      onToast(saved.persisted ? "已添加书签 · 可在书签栏查看" : "未能写入本地存储：书签仅在本次会话保留");
    }
  };

  const onToggleFavorite = () => {
    const added = toggleFavorite({ path: info.path, name: info.name, kind, size: info.size });
    onToast(added ? "已加入收藏" : "已取消收藏");
  };

  const sortedBookmarks = useMemo(() => {
    const list = [...bookmarks];
    if (isPdf || (isOffice && officeKind === "docx")) return list.sort((a, b) => (a.anchor.page ?? 0) - (b.anchor.page ?? 0));
    if (isOffice && officeKind === "pptx") return list.sort((a, b) => (a.anchor.slide ?? 0) - (b.anchor.slide ?? 0));
    if (isOffice && officeKind === "xlsx") {
      const order = new Map((officeCtx?.sheetNames ?? []).map((n, i) => [n, i]));
      return list.sort(
        (a, b) =>
          (order.get(a.anchor.sheet ?? "") ?? Number.MAX_SAFE_INTEGER) - (order.get(b.anchor.sheet ?? "") ?? Number.MAX_SAFE_INTEGER) ||
          (a.anchor.cell ?? "").localeCompare(b.anchor.cell ?? ""),
      );
    }
    if (isMd) {
      const order = new Map((md?.outline ?? []).map((n, i) => [n.id, i]));
      return list.sort(
        (a, b) => (order.get(a.anchor.headingId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.anchor.headingId) ?? Number.MAX_SAFE_INTEGER),
      );
    }
    return list.sort((a, b) => (a.anchor.scrollFrac ?? 0) - (b.anchor.scrollFrac ?? 0));
  }, [bookmarks, isPdf, isMd, md, isOffice, officeKind, officeCtx]);

  const bookmarkFingerprintStale = useCallback(
    (b: Bookmark): boolean =>
      !!(b.anchor.fingerprint && info.fingerprint && b.anchor.fingerprint !== info.fingerprint),
    [info.fingerprint],
  );

  const officeContextFor = useCallback((): OfficeContext => {
    const k: OfficeDocKind = officeKind ?? "docx";
    return {
      ...(officeCtx ?? {}),
      kind: k,
      fingerprint: officeCtx?.fingerprint ?? info.fingerprint,
    };
  }, [officeCtx, officeKind, info.fingerprint]);

  const isBookmarkInvalid = useCallback(
    (b: Bookmark): boolean => {
      if (bookmarkFingerprintStale(b)) return true;
      if (isOffice && officeKind) {
        if (!officeCtx) return false; // 排版上下文尚未报告，不妄判失效；跳转时仍会校验
        return validateAnchor(b.anchor, officeContextFor()).status !== "valid";
      }
      if (isMd) {
        if (!b.anchor.headingId) return true;
        const el = articleRef.current?.querySelector(`#${CSS.escape(b.anchor.headingId)}`);
        return !el;
      }
      if (isTxt) return b.anchor.scrollFrac == null || b.anchor.scrollFrac < 0 || b.anchor.scrollFrac > 1;
      if (isPdf) return b.anchor.page == null || b.anchor.page < 0 || b.anchor.page >= total;
      return false;
    },
    [isMd, isTxt, isPdf, isOffice, officeKind, officeCtx, total, bookmarkFingerprintStale, officeContextFor],
  );

  const bookmarkSubtitle = (b: Bookmark): string => {
    if (isOffice && officeKind) {
      if (officeKind === "docx" && b.anchor.page != null) return `第 ${b.anchor.page + 1} 页`;
      if (officeKind === "pptx" && b.anchor.slide != null) return `第 ${b.anchor.slide + 1} 页幻灯片`;
      if (officeKind === "xlsx" && b.anchor.sheet) return b.anchor.cell ? `${b.anchor.sheet} · ${b.anchor.cell}` : b.anchor.sheet;
      return "";
    }
    if (b.anchor.page != null) return `第 ${b.anchor.page + 1} 页`;
    if (b.anchor.scrollFrac != null) return `读至 ${Math.round(b.anchor.scrollFrac * 100)}%`;
    return "";
  };

  const jumpToBookmark = (b: Bookmark) => {
    if (bookmarkFingerprintStale(b)) {
      const msg = "原文件内容已变化，这个书签的位置可能已失效，请重新定位。";
      onToast(msg);
      setPositionNotice(msg);
      return;
    }
    if (isOffice && officeKind) {
      const validation = validateAnchor(b.anchor, officeContextFor());
      if (validation.status !== "valid") {
        const msg = validation.message ?? "这个书签的位置已失效，请重新定位。";
        onToast(msg);
        setPositionNotice(msg);
        return;
      }
      if (validation.reason === "cell-invalid" && validation.message) setPositionNotice(validation.message);
      const nonce = ++officeJumpNonceRef.current;
      setOfficeJump({ anchor: b.anchor, nonce });
      if (window.innerWidth < 1080) setSidebar(false, false);
      return;
    }
    if (isMd) {
      if (b.anchor.headingId) {
        const el = articleRef.current?.querySelector(`#${CSS.escape(b.anchor.headingId)}`);
        if (el) {
          scrollToAnchor(b.anchor.headingId);
          return;
        }
      }
      if (b.anchor.scrollFrac != null) scrollToFrac(b.anchor.scrollFrac);
      return;
    }
    if (isTxt) {
      if (b.anchor.scrollFrac != null) scrollToFrac(b.anchor.scrollFrac);
      return;
    }
    if (isPdf && b.anchor.page != null) {
      goToPage(b.anchor.page, b.anchor.pageFrac);
    }
  };

  const relocateBookmark = (b: Bookmark) => {
    if (isOffice && !officeLoc) {
      onToast("正在确认当前位置，请稍候");
      return;
    }
    const { anchor, title } = buildCurrentAnchor();
    const persisted = moveBookmark(info.path, b.id, anchor, title);
    onToast(persisted ? "书签已更新到当前位置" : "书签已更新，但未能写入本地存储");
  };

  const openBookmarksPanel = () => {
    setSideTab("bookmarks");
    setSidebar(true);
  };

  /* ================================================================ */
  /* 侧栏 / 导航开关                                                    */
  /* ================================================================ */

  const hasSidebar = (isPdf && total > 0) || isMd || isTxt || isOffice;
  const toggleSidebar = useCallback(() => {
    if (!hasSidebar) return;
    setSidebarOpen((v) => {
      sidebarTouchedRef.current = true;
      return !v;
    });
  }, [hasSidebar]);

  const closeAa = useCallback((refocus = true) => {
    setAaOpen(false);
    if (refocus) aaTriggerRef.current?.focus();
  }, []);
  const closeMore = useCallback((refocus = true) => {
    setMoreOpen(false);
    if (refocus) moreTriggerRef.current?.focus();
  }, []);

  const onSideTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next: "outline" | "bookmarks" = sideTab === "outline" ? "bookmarks" : "outline";
      setSideTab(next);
      sideTabRefs.current[next]?.focus();
    }
  };

  /* ================================================================ */
  /* 面包屑                                                              */
  /* ================================================================ */

  const pdfSearchHighlights: PdfSearchHighlight[] = useMemo(
    () =>
      isPdf && findOpen && (pdfFind.status === "loading" || pdfFind.status === "ready")
        ? pdfFind.hits.map((h) => ({ page: h.page, rect: h.rect }))
        : [],
    [isPdf, findOpen, pdfFind.status, pdfFind.hits],
  );
  const pdfActiveHighlight: PdfSearchHighlight | null = useMemo(() => {
    if (!isPdf || !findOpen || pdfFind.active < 0) return null;
    const h = pdfFind.hits[pdfFind.active];
    return h ? { page: h.page, rect: h.rect } : null;
  }, [isPdf, findOpen, pdfFind.active, pdfFind.hits]);

  const crumb = useMemo((): [string, string] => {
    if (isPdf) return [meta.cn, total > 0 ? `第 ${page + 1} / ${total} 页` : ""];
    if (isMd) {
      const second = activeHeadingTitle ?? md?.outline[0]?.title ?? info.name.replace(/\.[^.]+$/, "");
      return [meta.cn, stripHeadingNumber(second)];
    }
    if (isTxt) return [meta.cn, info.name];
    if (isOffice && officeKind) return [meta.cn, officeLoc ? describeOfficeLocation(officeLoc) : info.name];
    return [meta.cn, info.name];
  }, [isPdf, isMd, isTxt, isOffice, officeKind, officeLoc, meta.cn, page, total, activeHeadingTitle, md, info.name]);

  // 当前页/标题变化时把侧栏活动项滚入可见区；用户正在主动滚动目录时不争抢、不移动输入焦点
  useEffect(() => {
    if (!sidebarOpen) return;
    const body = sideBodyRef.current;
    if (!body) return;
    if (performance.now() < sideUserActiveUntilRef.current) return;
    const active = body.querySelector<HTMLElement>(".side-outline.active, .side-page.active");
    if (!active) return;
    const br = body.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    const topPad = 10;
    const bottomPad = 12;
    if (ar.top < br.top + topPad || ar.bottom > br.bottom - bottomPad) {
      const target = body.scrollTop + (ar.top - br.top) - (br.height - ar.height) / 2;
      body.scrollTop = Math.max(0, target);
    }
  }, [sidebarOpen, sideTab, page, activeHeading, total, md, doc.docId]);

  /* ================================================================ */
  /* 快捷键（仅当前激活的标签页响应）                                     */
  /* ================================================================ */

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey) {
        if (key === "b" && !e.shiftKey && hasSidebar) {
          e.preventDefault();
          toggleSidebar();
          return;
        }
        if (key === "f" && !e.shiftKey && (isMd || isTxt || isPdf)) {
          e.preventDefault();
          openFind();
          return;
        }
        if (isPdf && total > 0) {
          if (key === "g" && !e.shiftKey) {
            e.preventDefault();
            focusPageInput();
            return;
          }
          if (e.key === "=" || e.key === "+") {
            e.preventDefault();
            zoomBy(1.1);
            return;
          }
          if (e.key === "-" || e.key === "_") {
            e.preventDefault();
            zoomBy(1 / 1.1);
            return;
          }
          if (e.key === "0") {
            e.preventDefault();
            applyScale(1);
            return;
          }
        }
      }
      if (e.key === "Escape") {
        if (aaOpen) {
          closeAa(true);
          return;
        }
        if (moreOpen) {
          closeMore(true);
          return;
        }
        if (linkPrompt) {
          setLinkPrompt(null);
          return;
        }
        if (findOpen) {
          if (findComposingRef.current) return;
          closeFind();
          return;
        }
        if (sidebarOpen && window.innerWidth < 1080) {
          setSidebar(false, false);
          sidebarToggleRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    active,
    hasSidebar,
    toggleSidebar,
    isMd,
    isTxt,
    isPdf,
    total,
    openFind,
    closeFind,
    findComposing,
    focusPageInput,
    zoomBy,
    applyScale,
    linkPrompt,
    findOpen,
    aaOpen,
    moreOpen,
    closeAa,
    closeMore,
    sidebarOpen,
  ]);

  /* ================================================================ */
  /* 渲染                                                               */
  /* ================================================================ */

  const changeEncoding = (value: string) => {
    setFindOpen(false);
    setActiveHeading(null);
    restoredScrollForRef.current = "";
    setEncoding(value === "auto" ? null : value);
  };

  const scalePct = Math.round(scale * 100);
  const showBrowserPdfNotice = isPdf && preview;
  const narrow = typeof window !== "undefined" && window.innerWidth < 1080;

  const outlineNumbered = useMemo(() => {
    let n2 = 0;
    return (md?.outline ?? []).map((node) => {
      if (node.level === 2) n2 += 1;
      return { node, num2: n2 };
    });
  }, [md]);

  return (
    <div className={`screen reader ${active ? "is-active" : "is-hidden"}`} aria-hidden={!active} inert={!active}>
      {sidebarOpen && hasSidebar && narrow ? (
        <button
          className="sidebar-scrim"
          type="button"
          aria-label="收起目录"
          tabIndex={-1}
          onClick={() => setSidebar(false)}
        />
      ) : null}

      {sidebarOpen && hasSidebar ? (
        <aside className="sidebar reader-side" aria-label={isPdf ? "页面列表" : "目录与书签"}>
          <SidebarBrand onHome={onHome} onCollapse={() => setSidebar(false)} />

          <div className="side-tabs" role="tablist" aria-label="目录与书签">
            <button
              ref={(el) => {
                sideTabRefs.current.outline = el;
              }}
              type="button"
              role="tab"
              id="side-tab-outline"
              aria-selected={sideTab === "outline"}
              data-testid="side-tab-outline"
              onClick={() => setSideTab("outline")}
              onKeyDown={onSideTabKeyDown}
            >
              目录
            </button>
            <button
              ref={(el) => {
                sideTabRefs.current.bookmarks = el;
              }}
              type="button"
              role="tab"
              id="side-tab-bookmarks"
              aria-selected={sideTab === "bookmarks"}
              data-testid="side-tab-bookmarks"
              onClick={() => setSideTab("bookmarks")}
              onKeyDown={onSideTabKeyDown}
            >
              书签
            </button>
          </div>

          <div
            className="side-body"
            ref={sideBodyRef}
            onWheel={() => {
              sideUserActiveUntilRef.current = performance.now() + 2500;
            }}
            onTouchStart={() => {
              sideUserActiveUntilRef.current = performance.now() + 2500;
            }}
            onPointerDown={() => {
              sideUserActiveUntilRef.current = performance.now() + 2500;
            }}
          >
            {sideTab === "outline" ? (
              <>
                {isPdf
                  ? Array.from({ length: total }, (_, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`side-page ${page === i ? "active" : ""}`}
                        aria-current={page === i ? "page" : undefined}
                        aria-label={`第 ${i + 1} 页`}
                        title={`第 ${i + 1} 页`}
                        onClick={() => goToPage(i)}
                      >
                        {i + 1}
                      </button>
                    ))
                  : null}
                {isMd && md
                  ? outlineNumbered.map(({ node, num2 }, i) => {
                      const lvl = Math.min(Math.max(node.level, 1), 3);
                      return (
                        <button
                          key={node.id ?? `${i}-${node.title}`}
                          type="button"
                          className={`side-outline side-l${lvl} ${activeHeading && node.id === activeHeading ? "active" : ""}`}
                          data-heading-id={node.id ?? undefined}
                          aria-current={activeHeading && node.id === activeHeading ? "location" : undefined}
                          title={node.title}
                          onClick={() => node.id && scrollToAnchor(node.id)}
                        >
                          {lvl === 1 ? <IconChevronDown size={14} className="side-caret" /> : null}
                          {lvl === 2 ? <span className="side-num">{String(num2).padStart(2, "0")}</span> : null}
                          <span className="side-outline-title">{lvl === 2 ? stripHeadingNumber(node.title) : node.title}</span>
                        </button>
                      );
                    })
                  : null}
                {isMd && !md && loading ? <div className="side-empty">正在生成大纲…</div> : null}
                {isMd && md && md.outline.length === 0 ? (
                  <div className="side-empty">这份笔记没有标题，没有生成大纲。</div>
                ) : null}
                {isTxt ? (
                  <div className="side-empty side-txt-hint">
                    <span>纯文本没有目录。</span>
                    <button type="button" className="link-btn" onClick={openBookmarksPanel}>
                      查看书签
                    </button>
                  </div>
                ) : null}
                {isOffice ? (
                  <div className="side-empty side-txt-hint">
                    <span>Office 文档按页、幻灯片、工作表和单元格记录阅读位置。</span>
                    <button type="button" className="link-btn" onClick={openBookmarksPanel}>
                      查看书签
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {sortedBookmarks.length === 0 ? (
                  <div className="side-empty">还没有书签。点击工具栏的书签图标，把当前位置记下来。</div>
                ) : (
                  sortedBookmarks.map((b) => {
                    const invalid = isBookmarkInvalid(b);
                    const sub = bookmarkSubtitle(b);
                    return (
                      <div
                        key={b.id}
                        className={`bookmark-item ${invalid ? "is-invalid" : ""}`}
                        data-testid="bookmark-item"
                      >
                        <button
                          type="button"
                          className="bm-main"
                          title={b.title}
                          onClick={() => jumpToBookmark(b)}
                        >
                          <IconBookmark size={15} />
                          <span className="bm-text">
                            <span className="bm-title">{b.title}</span>
                            <span className="bm-sub">
                              {sub}
                              {invalid ? " · 位置可能已变化" : ""}
                            </span>
                          </span>
                        </button>
                        <span className="bm-actions">
                          {invalid ? (
                            <button
                              type="button"
                              className="bm-relocate"
                              title="把书签重新定位到当前阅读位置"
                              onClick={() => relocateBookmark(b)}
                            >
                              重新定位
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label="移除书签"
                            title="移除书签"
                            onClick={() => {
                              const persisted = removeBookmark(info.path, b.id);
                              onToast(persisted ? "已移除书签" : "书签已从本次会话移除，但未能写入本地存储");
                            }}
                          >
                            <IconClose size={13} />
                          </button>
                        </span>
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
          <LakeScene />
        </aside>
      ) : null}

      <div className="main-col">
        <ReaderTitlebar
          tabs={tabs}
          activeTabId={activeTabId}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onOpenFile={onPickFile}
        />

        <header className="docbar">
          <div className="docbar-left">
            {!sidebarOpen && hasSidebar ? (
              <button
                ref={sidebarToggleRef}
                className="icon-btn"
                type="button"
                data-testid="sidebar-toggle"
                aria-label="展开目录/书签"
                title="目录 / 书签（Ctrl+B）"
                onClick={() => setSidebar(true)}
              >
                <IconSidebar size={17} />
              </button>
            ) : null}
            <button
              className="icon-btn"
              type="button"
              aria-label="后退"
              title="后退"
              disabled={!canBack}
              onClick={onBack}
            >
              <IconChevronLeft size={18} />
            </button>
            <button
              className="icon-btn"
              type="button"
              aria-label="前进"
              title="前进"
              disabled={!canForward}
              onClick={onForward}
            >
              <IconChevronRight size={18} />
            </button>
            <nav className="doc-crumb" aria-label="当前位置">
              <span className="crumb-first">{crumb[0]}</span>
              <span className="crumb-sep" aria-hidden="true">
                /
              </span>
              <span className="crumb-second" title={crumb[1]}>
                {crumb[1]}
              </span>
            </nav>
          </div>

          <div className="doc-tools">
            {(isMd || isTxt || isPdf) ? (
              <button
                className={`icon-btn ${findOpen ? "active" : ""}`}
                type="button"
                data-testid="find-toggle"
                aria-label="在文档中查找"
                title="在文档中查找（Ctrl+F）"
                aria-pressed={findOpen}
                onClick={() => (findOpen ? closeFind() : openFind())}
              >
                <IconSearch size={17} />
              </button>
            ) : null}

            {isOffice ? (
              <button
                className={`icon-btn ${bookmarkHere ? "is-on" : ""}`}
                type="button"
                data-testid="bookmark-toggle"
                aria-label={bookmarkHere ? "移除书签" : "添加书签"}
                title={officeLoc ? "书签" : "正在确认当前位置…"}
                aria-pressed={bookmarkHere}
                disabled={isOffice && !officeLoc}
                onClick={onToggleBookmark}
              >
                {bookmarkHere ? <IconBookmarkFilled size={17} /> : <IconBookmark size={17} />}
              </button>
            ) : (
              <button
                className={`icon-btn ${bookmarkHere ? "is-on" : ""}`}
                type="button"
                data-testid="bookmark-toggle"
                aria-label={bookmarkHere ? "移除书签" : "添加书签"}
                title="书签"
                aria-pressed={bookmarkHere}
                onClick={onToggleBookmark}
              >
                {bookmarkHere ? <IconBookmarkFilled size={17} /> : <IconBookmark size={17} />}
              </button>
            )}

            <button
              ref={aaTriggerRef}
              className="aa-btn"
              type="button"
              data-testid="aa-toggle"
              aria-haspopup="dialog"
              aria-expanded={aaOpen}
              aria-label="阅读偏好"
              title="阅读偏好"
              onClick={() => setAaOpen((v) => !v)}
            >
              Aa
            </button>
            <button
              ref={moreTriggerRef}
              className="icon-btn"
              type="button"
              data-testid="more-toggle"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label="更多"
              title="更多"
              onClick={() => setMoreOpen((v) => !v)}
            >
              <IconMore size={17} />
            </button>

            <PopupShell
              open={aaOpen}
              onClose={closeAa}
              triggerRef={aaTriggerRef}
              panelId="aa-popover"
              role="dialog"
              className="popover aa-popover"
            >
              <div className="popover-title">阅读偏好</div>
              <div className="field-row">
                <span className="field-label">字号</span>
                <span className="stepper">
                  <button
                    type="button"
                    aria-label="减小字号"
                    disabled={prefs.fontSize <= FONT_SIZE_MIN}
                    onClick={() => updatePrefs({ fontSize: prefs.fontSize - 1 })}
                  >
                    <IconMinus size={13} />
                  </button>
                  <span className="step-val">{prefs.fontSize}</span>
                  <button
                    type="button"
                    aria-label="增大字号"
                    disabled={prefs.fontSize >= FONT_SIZE_MAX}
                    onClick={() => updatePrefs({ fontSize: prefs.fontSize + 1 })}
                  >
                    <IconPlus size={13} />
                  </button>
                </span>
              </div>
              <div className="field-row">
                <span className="field-label">行距</span>
                <span className="segmented">
                  {[1.5, 1.8, 2.1].map((lh) => (
                    <button
                      key={lh}
                      type="button"
                      className={prefs.lineHeight === lh ? "active" : ""}
                      onClick={() => updatePrefs({ lineHeight: lh })}
                    >
                      {lh === 1.5 ? "紧凑" : lh === 1.8 ? "标准" : "宽松"}
                    </button>
                  ))}
                </span>
              </div>
              <div className="field-row">
                <span className="field-label">主题</span>
                <span className="segmented" data-testid="theme-seg">
                  <button
                    type="button"
                    className={pref === "system" ? "active" : ""}
                    onClick={() => setPref("system")}
                  >
                    跟随系统
                  </button>
                  <button
                    type="button"
                    className={pref === "light" ? "active" : ""}
                    onClick={() => setPref("light")}
                  >
                    浅色
                  </button>
                  <button
                    type="button"
                    className={pref === "dark" ? "active" : ""}
                    onClick={() => setPref("dark")}
                  >
                    深色
                  </button>
                </span>
              </div>
              {(isMd || isTxt) ? (
                <div className="field-row">
                  <span className="field-label">编码</span>
                  <select
                    className="enc-select"
                    aria-label="文本编码"
                    value={encoding ?? "auto"}
                    onChange={(e) => changeEncoding(e.target.value)}
                  >
                    <option value="auto">自动{textMeta ? `（${textMeta.encodingLabel}）` : ""}</option>
                    {TEXT_ENCODINGS.map((enc) => (
                      <option key={enc.value} value={enc.value}>
                        {enc.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="field-row">
                <span className="field-label">收藏此文件</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={favHere}
                  aria-label={favHere ? "取消收藏" : "收藏此文件"}
                  onClick={onToggleFavorite}
                >
                  {favHere ? <IconStarFilled size={16} /> : <IconStar size={16} />}
                </button>
              </div>
            </PopupShell>

            <PopupShell
              open={moreOpen}
              onClose={closeMore}
              triggerRef={moreTriggerRef}
              panelId="more-menu"
              role="menu"
              className="menu more-menu"
            >
              <button
                className="menu-item"
                type="button"
                data-testid="reader-home"
                onClick={() => {
                  closeMore();
                  onHome();
                }}
              >
                <IconHome size={16} />
                返回首页
              </button>
              <button
                className="menu-item"
                type="button"
                data-testid="theme-toggle"
                onClick={() => {
                  closeMore();
                  toggle();
                }}
              >
                {resolved === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
                {resolved === "dark" ? "切换到浅色主题" : "切换到深色主题"}
              </button>
              <button
                className="menu-item"
                type="button"
                onClick={() => {
                  closeMore();
                  onPickFile();
                }}
              >
                <IconOpenFile size={16} />
                打开文件
                <span className="mi-hint">Ctrl+O</span>
              </button>
              {isTxt ? (
                <button
                  className="menu-item"
                  type="button"
                  onClick={() => {
                    closeMore();
                    openBookmarksPanel();
                  }}
                >
                  <IconBookmark size={16} />
                  书签栏
                </button>
              ) : null}
              {hasSidebar ? (
                <button
                  className="menu-item"
                  type="button"
                  onClick={() => {
                    closeMore();
                    toggleSidebar();
                  }}
                >
                  <IconList size={16} />
                  目录
                  <span className="mi-hint">Ctrl+B</span>
                </button>
              ) : null}
              <div className="menu-sep" />
              <button
                className="menu-item"
                type="button"
                onClick={() => {
                  closeMore();
                  onOpenSettings();
                }}
              >
                <IconSettings size={16} />
                默认应用与设置…
              </button>
            </PopupShell>
          </div>
        </header>

        {isPdf && total > 0 ? (
          <div className="pdf-tools-row" data-testid="pdf-subbar">
            <div className="pdf-tools" role="toolbar" aria-label="页码与缩放">
              <button
                className={`seg ${fit === "width" ? "active" : ""}`}
                type="button"
                aria-pressed={fit === "width"}
                title="适应窗口宽度"
                onClick={() => chooseFit("width")}
              >
                适宽
              </button>
              <button
                className={`seg ${fit === "page" ? "active" : ""}`}
                type="button"
                aria-pressed={fit === "page"}
                title="整页可见"
                onClick={() => chooseFit("page")}
              >
                整页
              </button>
              <button
                className={`seg ${fit === "custom" && Math.abs(scale - 1) < 0.005 ? "active" : ""}`}
                type="button"
                aria-pressed={fit === "custom" && Math.abs(scale - 1) < 0.005}
                title="实际大小 100%（Ctrl+0）"
                onClick={() => applyScale(1)}
              >
                100%
              </button>
              <span className="tool-sep" aria-hidden="true" />
              <button
                className="icon-btn"
                type="button"
                aria-label="缩小"
                title="缩小（Ctrl+-）"
                onClick={() => zoomBy(1 / 1.1)}
              >
                <IconMinus size={15} />
              </button>
              <span className="zoom-pct" title="当前缩放" aria-live="polite">
                {scalePct}%
              </span>
              <button
                className="icon-btn"
                type="button"
                aria-label="放大"
                title="放大（Ctrl+=）"
                onClick={() => zoomBy(1.1)}
              >
                <IconPlus size={15} />
              </button>
              <span className="tool-sep" aria-hidden="true" />
              <form className="page-jump" onSubmit={submitPageJump}>
                <input
                  ref={pageInputRef}
                  className="page-input"
                  inputMode="numeric"
                  aria-label={`页码，共 ${total} 页（Ctrl+G）`}
                  title="输入页码后回车跳转（Ctrl+G）"
                  value={pageInput}
                  onFocus={(e) => {
                    pageInputFocusedRef.current = true;
                    e.currentTarget.select();
                  }}
                  onBlur={() => {
                    pageInputFocusedRef.current = false;
                    setPageInput(String(pageRef.current + 1));
                  }}
                  onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setPageInput(String(pageRef.current + 1));
                      e.currentTarget.blur();
                    } else if (e.key === "Enter") {
                      // 显式处理回车，避免依赖隐式表单提交（无提交按钮时不同环境行为不一致）
                      e.preventDefault();
                      submitPageJump(e);
                    }
                  }}
                />
                <span className="page-total">/ {total}</span>
              </form>
            </div>
          </div>
        ) : null}

        {findOpen && (isMd || isTxt || isPdf) ? (
          <div className="find-bar" role="search">
            <IconSearch size={14} />
            <input
              ref={findInputRef}
              className="find-input"
              data-testid="find-input"
              type="text"
              value={findQuery}
              placeholder={isPdf ? "在当前文档中查找（Enter 下一处，Shift+Enter 上一处）" : "在当前文档中查找"}
              aria-label="查找内容"
              onChange={(e) => setFindQuery(e.target.value)}
              onCompositionStart={() => {
                findComposingRef.current = true;
                setFindComposing(true);
              }}
              onCompositionEnd={(e) => {
                findComposingRef.current = false;
                setFindComposing(false);
                setFindQuery(e.currentTarget.value);
              }}
              onKeyDown={onFindKeyDown}
            />
            <span className="find-count" data-testid="find-count" aria-live="polite">
              {findCountText}
            </span>
            <button
              className="icon-btn"
              type="button"
              aria-label="上一处"
              title="上一处（Shift+Enter）"
              disabled={!findHasHits}
              onClick={() => stepFind(-1)}
            >
              <IconArrowLeft size={14} />
            </button>
            <button
              className="icon-btn"
              type="button"
              aria-label="下一处"
              title="下一处（Enter）"
              disabled={!findHasHits}
              onClick={() => stepFind(1)}
            >
              <IconArrowRight size={14} />
            </button>
            <button className="icon-btn" type="button" aria-label="关闭查找" title="关闭（Esc）" onClick={closeFind}>
              <IconClose size={13} />
            </button>
          </div>
        ) : null}

        {textMeta && !textMeta.certain && (isMd || isTxt) ? (
          <div className="notice notice-warn" role="alert">
            <span>
              无法可靠识别这段文字的编码，当前按「{textMeta.encodingLabel}」有损显示，可能乱码。请选择正确编码：
            </span>
            <select
              className="enc-select"
              aria-label="选择文本编码"
              value={encoding ?? "auto"}
              onChange={(e) => changeEncoding(e.target.value)}
            >
              <option value="auto">自动识别</option>
              {TEXT_ENCODINGS.map((enc) => (
                <option key={enc.value} value={enc.value}>
                  {enc.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {positionNotice ? (
          <div className="notice notice-warn" role="status" data-testid="position-notice">
            <span>{positionNotice}</span>
            <button
              type="button"
              className="link-btn"
              aria-label="关闭位置提示"
              onClick={() => setPositionNotice(null)}
            >
              知道了
            </button>
          </div>
        ) : null}

        {blocked ? (
          <div className="notice notice-info" role="status">
            <span>
              已拦截离线资源：{blocked.images > 0 ? `${blocked.images} 张远程图片` : ""}
              {blocked.images > 0 && blocked.links > 0 ? "、" : ""}
              {blocked.links > 0 ? `${blocked.links} 个外部链接` : ""}。图片需你点击才会加载，外链需你确认才会在浏览器打开。
            </span>
          </div>
        ) : null}

        <main
          ref={scrollRef}
          className={`reader-main content content-${kind} ${isPdf ? "content-pdf" : ""}`}
          tabIndex={-1}
          style={
            {
              "--prose-size": `${prefs.fontSize}px`,
              "--prose-lh": prefs.lineHeight,
            } as CSSProperties
          }
        >
          {showBrowserPdfNotice ? (
            <div className="state-card">
              <b>PDF 需要在 Windows 桌面版中查看</b>
              <span>
                当前是浏览器预览（模拟数据），不渲染 PDF。桌面版内置离线渲染引擎；这份文件共 {total || "若干"} 页。
              </span>
            </div>
          ) : null}

          {isPdf && !showBrowserPdfNotice ? (
            <PdfView
              key={`${doc.docId}:${nonce}`}
              doc={doc}
              scale={scale}
              scrollRef={scrollRef}
              jumpSignal={jumpSignal}
              initialPage={initialPage}
              onPresented={onPdfPresented}
              onFatal={onFailed}
              onZoomAt={(factor, x, y) => zoomBy(factor, { x, y })}
              onJumpApplied={onPdfJumpApplied}
              active={active}
              searchHits={pdfSearchHighlights}
              activeHit={pdfActiveHighlight}
            />
          ) : null}

          {isOffice ? (
            <OfficeView
              key={`${doc.docId}:${nonce}`}
              doc={doc}
              active={active}
              onPresented={onPresented}
              onFailed={onFailed}
              onLocationChange={handleOfficeLocation}
              onNotice={handleOfficeNotice}
              onContext={handleOfficeContext}
              jumpRequest={officeJump}
            />
          ) : null}

          {isMd ? (
            loading ? (
              <div className="state-card" role="status">
                <span className="spinner" />
                <span>正在排版…</span>
              </div>
            ) : md ? (
              <article
                ref={articleRef}
                className="prose"
                onClick={onArticleClick}
                dangerouslySetInnerHTML={{ __html: md.html }}
              />
            ) : null
          ) : null}

          {isTxt ? (
            loading ? (
              <div className="state-card" role="status">
                <span className="spinner" />
                <span>正在读取…</span>
              </div>
            ) : (
              <pre ref={txtRef} className="plain-text">
                {txt ?? ""}
              </pre>
            )
          ) : null}

          {!supported ? (
            <div className="state-card">
              <b>暂不支持这种格式</b>
              <span>
                「{info.name}」是 {meta.cn}。Quire 目前只读 PDF、DOCX、PPTX、XLSX、Markdown 和纯文本。
              </span>
            </div>
          ) : null}
        </main>
      </div>

      {linkPrompt ? (
        <div className="link-prompt" role="dialog" aria-label="打开外部链接">
          <div className="link-prompt-text">
            <b>要在系统默认浏览器中打开这个链接吗？</b>
            <code title={linkPrompt}>{linkPrompt}</code>
          </div>
          <div className="link-prompt-actions">
            <button className="btn btn-primary btn-sm" type="button" onClick={() => void confirmOpenExternal()}>
              打开链接
            </button>
            <button className="btn btn-sm" type="button" onClick={() => setLinkPrompt(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
