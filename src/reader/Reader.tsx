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
import PdfView from "./PdfView";
import OfficeView from "./OfficeView";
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
  buildTextThumbFromMarkdown,
  buildTextThumbFromPlain,
  downscaleImageUrl,
  registerImageThumb,
  registerTextThumb,
} from "../lib/thumbnails";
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

/* ------------------------------------------------------------------ */
/* 阅读进度本地持久化（按路径）                                          */
/* ------------------------------------------------------------------ */

const PROGRESS_KEY = "quire.progress.v1";

interface StoredProgress {
  page?: number;
  scale?: number;
  fit?: FitMode;
  scrollFrac?: number;
  at?: number;
}

function readProgressMap(): Record<string, StoredProgress> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? (obj as Record<string, StoredProgress>) : {};
  } catch {
    return {};
  }
}

function progressKey(path: string): string {
  return path.toLowerCase();
}

function loadProgress(path: string): StoredProgress | null {
  return readProgressMap()[progressKey(path)] ?? null;
}

function saveProgress(path: string, patch: StoredProgress): void {
  try {
    const map = readProgressMap();
    const key = progressKey(path);
    map[key] = { ...(map[key] ?? {}), ...patch };
    // 防止 Map 无限增长：超过 120 条时丢掉最旧的
    const entries = Object.entries(map);
    if (entries.length > 120) {
      entries.sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0));
      for (const [k] of entries.slice(0, entries.length - 120)) delete map[k];
    }
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    /* 本地存储不可用时静默忽略 */
  }
}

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
  const initialSaved = useMemo(() => loadProgress(info.path), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [fit, setFit] = useState<FitMode>(() => initialSaved?.fit ?? "width");
  const [scale, setScale] = useState<number>(() =>
    initialSaved && initialSaved.fit === "custom" && initialSaved.scale ? clampScale(initialSaved.scale) : 1,
  );
  const [page, setPage] = useState(0);
  const [pageInput, setPageInput] = useState("1");
  const [initialPage, setInitialPage] = useState(() => initialSaved?.page ?? 0);
  const [jumpSignal, setJumpSignal] = useState<{ page: number; nonce: number } | null>(null);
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

  /* ---------------- Markdown / TXT 状态 ---------------- */
  const [md, setMd] = useState<MarkdownHtml | null>(null);
  const [txt, setTxt] = useState<string | null>(null);
  const [textMeta, setTextMeta] = useState<{ encoding: string; encodingLabel: string; certain: boolean } | null>(null);
  const [encoding, setEncoding] = useState<string | null>(null); // null = 自动识别
  const [loading, setLoading] = useState(false);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [linkPrompt, setLinkPrompt] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ images: number; links: number } | null>(null);
  const restoredScrollForRef = useRef<string>("");
  const lastPctRef = useRef(-1);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const currentFracRef = useRef(0);
  const currentPageFracRef = useRef(0);
  const [pct, setPct] = useState(0);

  /* ---------------- 查找状态 ---------------- */
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [findCount, setFindCount] = useState(0);
  const findMarksRef = useRef<HTMLElement[]>([]);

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
    setActiveHeading(null);
    setInitialPage(0);
    setJumpSignal(null);
    setAaOpen(false);
    setMoreOpen(false);
    pdfReadyReset();
  }, [doc.docId, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  function pdfReadyReset() {
    const saved = loadProgress(info.path);
    restoreDoneRef.current = false;
    savedPageRef.current = saved?.page ?? 0;
    pendingAnchorRef.current = null;
    setFit(saved?.fit ?? "width");
    const initScale = saved && saved.fit === "custom" && saved.scale ? clampScale(saved.scale) : 1;
    scaleRef.current = initScale;
    setScale(initScale);
    pageRef.current = 0;
    setPage(0);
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
    const els = Array.from(root.querySelectorAll<HTMLElement>(".pdf-page"));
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
      page: Number(target.dataset.page ?? 0),
      fracX: Math.min(1, Math.max(0, (ax - r.left) / Math.max(1, r.width))),
      fracY: Math.min(1, Math.max(0, (ay - r.top) / Math.max(1, r.height))),
      offX: ax - rr.left,
      offY: ay - rr.top,
    };
  }, []);

  /** 应用新缩放：记录锚点 → 作废旧渲染任务 → 更新缩放。 */
  const applyScale = useCallback(
    (nextRaw: number, opts?: { anchorX?: number; anchorY?: number; keepFit?: boolean }) => {
      const next = clampScale(roundScale(nextRaw));
      if (Math.abs(next - scaleRef.current) < 0.004) {
        if (!opts?.keepFit) setFit("custom");
        return;
      }
      captureAnchor(opts?.anchorX, opts?.anchorY);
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
      applyScale(target, { keepFit: true });
    },
    [applyScale, isPdf, sizes],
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

  // 缩放后的锚点补偿：让锚点所在的那一点停在原来的屏幕位置
  useLayoutEffect(() => {
    if (!isPdf) return;
    const a = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (!a) return;
    const root = scrollRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(`.pdf-page[data-page="${a.page}"]`);
    if (!el) return;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const deltaY = r.top + a.fracY * r.height - (rr.top + a.offY);
    const deltaX = r.left + a.fracX * r.width - (rr.left + a.offX);
    root.scrollTop += deltaY;
    root.scrollLeft += deltaX;
  }, [scale, isPdf]);

  const detectPdfPage = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const els = root.querySelectorAll<HTMLElement>(".pdf-page");
    if (els.length === 0) return;
    const rr = root.getBoundingClientRect();
    const rects = Array.from(els, (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const next = pickCurrentPage(
      rects,
      { top: rr.top, bottom: rr.bottom },
      { top: root.scrollTop, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight },
    );
    if (next !== pageRef.current) {
      pageRef.current = next;
      setPage(next);
    }
  }, []);

  const goToPage = useCallback(
    (target: number) => {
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
      setJumpSignal({ page: t, nonce: Date.now() });
    },
    [doc.docId, isPdf, sizes, total],
  );

  // 恢复上次进度：等首次适配缩放算好后再跳页
  useEffect(() => {
    if (!isPdf || restoreDoneRef.current || total <= 0 || vp.width <= 0) return;
    if (fit !== "custom" && sizes.length > 0) {
      const target = computeFitScale(fit, sizes, 0, vp);
      if (Math.abs(target - scale) > 0.004) return; // 还在等适配缩放生效
    }
    restoreDoneRef.current = true;
    const saved = Math.min(Math.max(savedPageRef.current, 0), total - 1);
    setInitialPage(saved);
    if (saved > 0) {
      pageRef.current = saved;
      setPage(saved);
      setPageInput(String(saved + 1));
      setJumpSignal({ page: saved, nonce: Date.now() });
    }
    requestAnimationFrame(() => {
      onProgress(`第 ${saved + 1} / ${total} 页`);
    });
  }, [isPdf, vp, scale, fit, sizes, total]);

  // 页码输入框跟随当前页（聚焦编辑时不覆盖）
  useEffect(() => {
    if (isPdf && !pageInputFocusedRef.current) setPageInput(String(page + 1));
  }, [page, isPdf]);

  // 缩放 / 重排后重新判定当前页
  useEffect(() => {
    if (!isPdf) return;
    const id = requestAnimationFrame(() => detectPdfPage());
    return () => cancelAnimationFrame(id);
  }, [scale, total, doc.docId, detectPdfPage]);

  // 进度持久化（只在恢复完成后写）
  useEffect(() => {
    if (!isPdf || total <= 0 || !restoreDoneRef.current) return;
    if (page !== pageRef.current) return; // 等待恢复跳页的状态同步，避免把旧页码写回去
    saveProgress(info.path, { page, scale, fit, at: Date.now() });
    onProgress(`第 ${page + 1} / ${total} 页`);
  }, [isPdf, page, scale, fit, total, info.path, onProgress]);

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

  const scrollToAnchor = useCallback((id: string) => {
    const root = scrollRef.current;
    const article = articleRef.current;
    if (!root || !article) return;
    const el = article.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!el) return;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    root.scrollTop = Math.max(0, root.scrollTop + (r.top - rr.top) - 20);
    setActiveHeading(id);
  }, []);

  const scrollToFrac = useCallback((frac: number) => {
    const root = scrollRef.current;
    if (!root) return;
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
    if (isMd && md?.outline.length) setActiveHeading((prev) => prev ?? md.outline[0]?.id ?? null);
    const saved = loadProgress(info.path);
    const root = scrollRef.current;
    if (root && saved?.scrollFrac && saved.scrollFrac > 0.005) {
      const frac = saved.scrollFrac;
      requestAnimationFrame(() => {
        root.scrollTop = frac * Math.max(1, root.scrollHeight - root.clientHeight);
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
        detectPdfPage();
        const els = root.querySelectorAll<HTMLElement>(".pdf-page");
        const el = els[pageRef.current];
        if (el) {
          const r = el.getBoundingClientRect();
          const rr = root.getBoundingClientRect();
          currentPageFracRef.current = clamp01((rr.top + rr.height / 2 - r.top) / Math.max(1, r.height));
        }
        return;
      }
      if (!isMd && !isTxt) return;
      if (isMd && md && articleRef.current) {
        const rr = root.getBoundingClientRect();
        // 判定“当前所在标题”的基线：略低于视口顶部即可。
        // 偏移不能太大，否则两个相邻标题（如 setext「休息地点」与紧邻的「第三章」）
        // 会同时越过基线，刚点完侧栏却高亮成下一个标题。
        const line = rr.top + 72;
        let cur: string | null = null;
        for (const n of md.outline) {
          if (!n.id) continue;
          const el = articleRef.current.querySelector<HTMLElement>(`#${CSS.escape(n.id)}`);
          if (!el) continue;
          if (el.getBoundingClientRect().top <= line) cur = n.id;
          else break;
        }
        setActiveHeading((prev) => (prev === cur ? prev : cur));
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
      scrollSaveTimerRef.current = window.setTimeout(() => {
        saveProgress(info.path, { scrollFrac: frac, at: Date.now() });
      }, 350);
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(compute);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
    };
  }, [isPdf, isMd, isTxt, md, detectPdfPage, info.path, onProgress]);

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
    requestAnimationFrame(() => {
      const root = scrollRef.current;
      const img = root?.querySelector<HTMLImageElement>('.pdf-page[data-page="0"] img');
      const src = img?.src;
      if (!src) return;
      downscaleImageUrl(src)
        .then((u) => {
          if (u) registerImageThumb(info.path, doc.docId, u);
        })
        .catch(() => {});
    });
  }, [onPresented, info.path, doc.docId]);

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
    if (!findOpen) return;
    const id = requestAnimationFrame(() => runFind(findQuery, 0));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery, md, txt]);

  useEffect(() => {
    if (findOpen) return;
    const container = isMd ? articleRef.current : txtRef.current;
    if (container) clearFindMarks(container);
    findMarksRef.current = [];
    setFindCount(0);
    setFindIndex(0);
  }, [findOpen, isMd, md]);

  useEffect(() => {
    return () => {
      const container = isMd ? articleRef.current : txtRef.current;
      if (container) clearFindMarks(container);
    };
  }, [isMd]);

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    requestAnimationFrame(() => scrollRef.current?.focus());
  }, []);

  const stepFind = (delta: number) => {
    const count = findMarksRef.current.length;
    if (count === 0) return;
    const idx = (((findIndex + delta) % count) + count) % count;
    setFindIndex(idx);
    focusMark(idx);
  };

  const onFindKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      stepFind(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeFind();
    }
  };

  /* ================================================================ */
  /* 书签：添加 / 移除 / 跳转 / 失效判定                                  */
  /* ================================================================ */

  const activeHeadingTitle = useMemo(
    () => md?.outline.find((n) => n.id === activeHeading)?.title,
    [md, activeHeading],
  );

  const buildCurrentAnchor = useCallback((): { anchor: BookmarkAnchor; title: string } => {
    if (isPdf) {
      const pg = pageRef.current;
      return { anchor: { page: pg, pageFrac: currentPageFracRef.current }, title: `第 ${pg + 1} 页` };
    }
    if (isMd) {
      const headingTitle = activeHeadingTitle ?? undefined;
      return {
        anchor: { headingId: activeHeading ?? undefined, headingTitle, scrollFrac: currentFracRef.current },
        title: headingTitle ?? `读至 ${pct}%`,
      };
    }
    return { anchor: { scrollFrac: currentFracRef.current }, title: `读至 ${pct}%` };
  }, [isPdf, isMd, activeHeading, activeHeadingTitle, pct]);

  const bookmarkHere = useMemo(() => {
    if (isOffice) return false;
    const { anchor } = buildCurrentAnchor();
    return !!findBookmarkAt(info.path, anchor);
  }, [isOffice, buildCurrentAnchor, info.path, bookmarks]);

  const onToggleBookmark = () => {
    if (isOffice) return;
    const { anchor, title } = buildCurrentAnchor();
    const existing = findBookmarkAt(info.path, anchor);
    if (existing) {
      removeBookmark(info.path, existing.id);
      onToast("已移除书签");
    } else {
      addBookmark(info.path, { title, kind, anchor });
      onToast("已添加书签 · 可在书签栏查看");
    }
  };

  const onToggleFavorite = () => {
    const added = toggleFavorite({ path: info.path, name: info.name, kind, size: info.size });
    onToast(added ? "已加入收藏" : "已取消收藏");
  };

  const sortedBookmarks = useMemo(() => {
    const list = [...bookmarks];
    if (isPdf) return list.sort((a, b) => (a.anchor.page ?? 0) - (b.anchor.page ?? 0));
    if (isMd) {
      const order = new Map((md?.outline ?? []).map((n, i) => [n.id, i]));
      return list.sort(
        (a, b) => (order.get(a.anchor.headingId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.anchor.headingId) ?? Number.MAX_SAFE_INTEGER),
      );
    }
    return list.sort((a, b) => (a.anchor.scrollFrac ?? 0) - (b.anchor.scrollFrac ?? 0));
  }, [bookmarks, isPdf, isMd, md]);

  const isBookmarkInvalid = useCallback(
    (b: Bookmark): boolean => {
      if (isMd) {
        if (!b.anchor.headingId) return true;
        const el = articleRef.current?.querySelector(`#${CSS.escape(b.anchor.headingId)}`);
        return !el;
      }
      if (isTxt) return b.anchor.scrollFrac == null || b.anchor.scrollFrac < 0 || b.anchor.scrollFrac > 1;
      if (isPdf) return b.anchor.page == null || b.anchor.page < 0 || b.anchor.page >= total;
      return false;
    },
    [isMd, isTxt, isPdf, total],
  );

  const jumpToBookmark = (b: Bookmark) => {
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
      goToPage(b.anchor.page);
      const frac = b.anchor.pageFrac;
      if (frac != null) {
        requestAnimationFrame(() => {
          const root = scrollRef.current;
          if (!root) return;
          const el = root.querySelector<HTMLElement>(`.pdf-page[data-page="${b.anchor.page}"]`);
          if (!el) return;
          const r = el.getBoundingClientRect();
          const rr = root.getBoundingClientRect();
          const targetTop = r.top - rr.top + root.scrollTop;
          root.scrollTop = Math.min(
            Math.max(1, root.scrollHeight - root.clientHeight),
            Math.max(0, targetTop + frac * r.height - root.clientHeight / 2),
          );
        });
      }
    }
  };

  const relocateBookmark = (b: Bookmark) => {
    const { anchor, title } = buildCurrentAnchor();
    moveBookmark(info.path, b.id, anchor, title);
    onToast("书签已更新到当前位置");
  };

  const openBookmarksPanel = () => {
    setSideTab("bookmarks");
    setSidebar(true);
  };

  /* ================================================================ */
  /* 侧栏 / 导航开关                                                    */
  /* ================================================================ */

  const hasSidebar = (isPdf && total > 0) || isMd || isTxt;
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

  const crumb = useMemo((): [string, string] => {
    if (isPdf) return [meta.cn, total > 0 ? `第 ${page + 1} / ${total} 页` : ""];
    if (isMd) {
      const second = activeHeadingTitle ?? md?.outline[0]?.title ?? info.name.replace(/\.[^.]+$/, "");
      return [meta.cn, stripHeadingNumber(second)];
    }
    if (isTxt) return [meta.cn, info.name];
    return [meta.cn, info.name];
  }, [isPdf, isMd, isTxt, meta.cn, page, total, activeHeadingTitle, md, info.name]);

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
        if (key === "f" && !e.shiftKey && (isMd || isTxt)) {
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

          <div className="side-body">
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
              </>
            ) : (
              <>
                {sortedBookmarks.length === 0 ? (
                  <div className="side-empty">还没有书签。点击工具栏的书签图标，把当前位置记下来。</div>
                ) : (
                  sortedBookmarks.map((b) => {
                    const invalid = isBookmarkInvalid(b);
                    const sub =
                      b.anchor.page != null
                        ? `第 ${b.anchor.page + 1} 页`
                        : b.anchor.scrollFrac != null
                          ? `读至 ${Math.round(b.anchor.scrollFrac * 100)}%`
                          : "";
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
                              removeBookmark(info.path, b.id);
                              onToast("已移除书签");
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
            {(isMd || isTxt) ? (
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
                className="icon-btn"
                type="button"
                data-testid="bookmark-toggle"
                aria-disabled="true"
                disabled
                title="Office 文档暂只支持收藏整份文件"
              >
                <IconBookmark size={17} />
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

        {findOpen && (isMd || isTxt) ? (
          <div className="find-bar" role="search">
            <IconSearch size={14} />
            <input
              ref={findInputRef}
              className="find-input"
              type="text"
              value={findQuery}
              placeholder="在当前文档中查找"
              aria-label="查找内容"
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={onFindKeyDown}
            />
            <span className="find-count" aria-live="polite">
              {findQuery.trim() === ""
                ? ""
                : findCount > 0
                  ? `${findIndex + 1} / ${findCount}`
                  : "没有匹配"}
            </span>
            <button
              className="icon-btn"
              type="button"
              aria-label="上一处"
              title="上一处（Shift+Enter）"
              disabled={findCount === 0}
              onClick={() => stepFind(-1)}
            >
              <IconArrowLeft size={14} />
            </button>
            <button
              className="icon-btn"
              type="button"
              aria-label="下一处"
              title="下一处（Enter）"
              disabled={findCount === 0}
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
              active={active}
            />
          ) : null}

          {isOffice ? (
            <OfficeView doc={doc} active={active} onPresented={onPresented} onFailed={onFailed} />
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
