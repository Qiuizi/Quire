import { memo, useCallback, useEffect, useRef, useState } from "react";
import Home from "./reader/Home";
import Reader from "./reader/Reader";
import RecoveryCard, { type FailureInfo } from "./reader/RecoveryCard";
import Settings from "./settings/Settings";
import { PlainTitlebar } from "./components/Titlebar";
import { SAMPLE_MD, SAMPLE_NAME } from "./reader/sample";
import {
  type DocHandle,
  type OpenedDocument,
  SUPPORTED_KINDS,
  api,
  errorMessage,
  isTauri,
  kindFromName,
  nextSyntheticDocId,
  normalizeKind,
  preview,
  splitPath,
} from "./platform";
import {
  normalizeRecent,
  recordRecent,
  removeRecent as removeRecentEntry,
  samePath,
  updateRecentPosition,
  type RecentEntry,
} from "./lib/recent";
import { clearThumbs, removeThumb } from "./lib/thumbnails";
import { bookmarksStore } from "./lib/bookmarks";
import { favoritesStore } from "./lib/favorites";
import { prefsStore } from "./lib/prefs";
import { progressStore, repairCorruptProgress, retryProgress } from "./lib/progress";
import { pdfRender } from "./pdf/pdfRender";

type Phase = "boot" | "app";

const RECENT_KEY = "quire.recent.v1";
const MAX_TABS = 12;

interface Tab {
  id: string;
  doc: DocHandle;
  status: "loading" | "presented";
  nonce: number;
}

type NavEntry = { view: "home" } | { view: "tab"; tabId: string };

const MemoReader = memo(Reader);

function loadRecent(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    return normalizeRecent(JSON.parse(raw));
  } catch {
    return [];
  }
}

function persistRecent(list: RecentEntry[]): boolean {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** 关闭标签 / 换快照时释放：撤销该快照的全部位图缓存并让 Rust 侧丢弃快照。 */
function cleanupDoc(doc: DocHandle): void {
  if (doc.docId > 0) {
    pdfRender.dropDoc(doc.docId);
    void api.releaseDocument(doc.docId).catch(() => {});
  }
}

function unsupportedMessage(name: string): string {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (["doc", "ppt", "xls"].includes(ext)) {
    return `Quire 暂不支持旧版 Office 二进制格式（.${ext}）。请先用 Office / WPS 另存为 .${ext}x 后再打开。`;
  }
  if (["html", "htm", "epub"].includes(ext)) {
    return `Quire 目前只读 PDF、DOCX、PPTX、XLSX、Markdown 和纯文本，暂不支持 .${ext}。`;
  }
  return `暂不支持这种格式（.${ext || "未知扩展名"}）。Quire 目前只读 PDF、DOCX、PPTX、XLSX、Markdown 和纯文本。`;
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [showHome, setShowHome] = useState(true);
  const [failure, setFailure] = useState<FailureInfo | null>(null);
  const [recent, setRecent] = useState<RecentEntry[]>(loadRecent);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [navVersion, setNavVersion] = useState(0);
  const [recentUnsaved, setRecentUnsaved] = useState(false);
  // 本地存储写失败时，把「仅本次会话保留、未写入磁盘」的状态送到界面（不只提示成功）
  const bmStatus = bookmarksStore.useStatus();
  const favStatus = favoritesStore.useStatus();
  const prefStatus = prefsStore.useStatus();
  const progStatus = progressStore.useStatus();
  const otherUnsaved = recentUnsaved || bmStatus.dirty || favStatus.dirty || prefStatus.dirty;
  const progUnsaved = progStatus.dirty && !progStatus.corrupt;
  const progCorrupt = progStatus.corrupt;
  const storageUnsaved = otherUnsaved || progUnsaved || progCorrupt;
  const retryAllStorage = () => {
    retryProgress();
    bookmarksStore.retry();
    favoritesStore.retry();
    prefsStore.retry();
  };
  const repairProgress = () => {
    const res = repairCorruptProgress();
    if (!res.ok && res.error) setToastMsg(`进度修复失败：${res.error}`);
    else setToastMsg("已备份损坏的进度原始数据，并建立新的进度记录");
  };
  // 启动时探测一次进度表：损坏/读取受阻时即便停留在首页也能看到恢复提示（只读，不写盘）。
  useEffect(() => {
    progressStore.get("");
  }, []);

  const tabsRef = useRef<Tab[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const showHomeRef = useRef(true);
  const failureRef = useRef<FailureInfo | null>(null);
  const recentRef = useRef<RecentEntry[]>(recent);
  const phaseRef = useRef<Phase>("boot");
  const seqRef = useRef(0);
  const openChainRef = useRef<Promise<void>>(Promise.resolve());
  const toastTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const historyRef = useRef<NavEntry[]>([{ view: "home" }]);
  const histIdxRef = useRef(0);
  const dragDepthRef = useRef(0);

  phaseRef.current = phase;

  const applyTabs = (next: Tab[]) => {
    tabsRef.current = next;
    setTabs(next);
  };
  const applyActive = (id: string | null) => {
    activeIdRef.current = id;
    setActiveTabId(id);
  };
  const applyShowHome = (v: boolean) => {
    showHomeRef.current = v;
    setShowHome(v);
  };
  const applyFailure = (f: FailureInfo | null) => {
    failureRef.current = f;
    setFailure(f);
  };
  const applyRecent = (next: RecentEntry[], persist = true) => {
    recentRef.current = next;
    setRecent(next);
    if (persist) setRecentUnsaved(!persistRecent(next));
  };

  /* ---------------- 导航历史：首页 ↔ 活跃标签（后退 / 前进） ---------------- */

  const pushNav = (entry: NavEntry) => {
    const cur = historyRef.current[histIdxRef.current];
    if (cur && cur.view === entry.view && (entry.view === "home" || (cur.view === "tab" && cur.tabId === entry.tabId))) return;
    const next = historyRef.current.slice(0, histIdxRef.current + 1);
    next.push(entry);
    historyRef.current = next.length > 60 ? next.slice(next.length - 60) : next;
    histIdxRef.current = historyRef.current.length - 1;
    setNavVersion((v) => v + 1);
  };

  const entryValid = (e: NavEntry): boolean => e.view === "home" || tabsRef.current.some((t) => t.id === e.tabId);

  const findBackIndex = (): number => {
    let i = histIdxRef.current - 1;
    while (i >= 0 && !entryValid(historyRef.current[i])) i--;
    return i;
  };
  const findForwardIndex = (): number => {
    let i = histIdxRef.current + 1;
    while (i < historyRef.current.length && !entryValid(historyRef.current[i])) i++;
    return i < historyRef.current.length ? i : -1;
  };
  // navVersion 变化时重新计算可用的前进 / 后退
  const canBack = navVersion >= 0 && findBackIndex() >= 0;
  const canForward = navVersion >= 0 && findForwardIndex() >= 0;

  const applyNavEntry = (e: NavEntry) => {
    if (e.view === "home") {
      applyShowHome(true);
      applyFailure(null);
    } else {
      applyActive(e.tabId);
      applyShowHome(false);
      applyFailure(null);
    }
  };

  const goBack = useCallback(() => {
    const i = findBackIndex();
    if (i < 0) return;
    histIdxRef.current = i;
    applyNavEntry(historyRef.current[i]);
    setNavVersion((v) => v + 1);
  }, []);

  const goForward = useCallback(() => {
    const i = findForwardIndex();
    if (i < 0) return;
    histIdxRef.current = i;
    applyNavEntry(historyRef.current[i]);
    setNavVersion((v) => v + 1);
  }, []);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3400);
  }, []);

  /* ---------------- 把一个已建立的快照挂到标签页上 ---------------- */

  const attachHandle = (handle: DocHandle) => {
    const existing = tabsRef.current.find((t) => samePath(t.doc.info.path, handle.info.path));
    if (existing) {
      if (existing.doc.docId !== handle.docId) cleanupDoc(existing.doc);
      applyTabs(
        tabsRef.current.map((t) =>
          t.id === existing.id ? { ...t, doc: handle, status: "loading" as const, nonce: t.nonce + 1 } : t,
        ),
      );
      applyActive(existing.id);
      applyShowHome(false);
      applyFailure(null);
      pushNav({ view: "tab", tabId: existing.id });
      return;
    }

    let nextTabs: Tab[] = [
      ...tabsRef.current,
      { id: `tab-${++seqRef.current}`, doc: handle, status: "loading" as const, nonce: 1 },
    ];
    if (nextTabs.length > MAX_TABS) {
      const overflow = nextTabs.length - MAX_TABS;
      const victims = nextTabs
        .slice(0, nextTabs.length - 1)
        .filter((t) => t.id !== activeIdRef.current)
        .slice(0, overflow);
      victims.forEach((v) => cleanupDoc(v.doc));
      nextTabs = nextTabs.filter((t) => !victims.includes(t));
    }
    const created = nextTabs[nextTabs.length - 1];
    applyTabs(nextTabs);
    applyActive(created.id);
    applyShowHome(false);
    applyFailure(null);
    pushNav({ view: "tab", tabId: created.id });
  };

  /* ---------------- 内容真正呈现后才记入最近列表 ---------------- */

  const markPresented = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab || tab.status === "presented") return;
    applyTabs(tabsRef.current.map((t) => (t.id === tabId ? { ...t, status: "presented" as const } : t)));
    if (isTauri) applyRecent(recordRecent(recentRef.current, tab.doc.info, Date.now()));
  }, []);

  const markFailed = useCallback((tabId: string, message: string) => {
    const idx = tabsRef.current.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const tab = tabsRef.current[idx];
    cleanupDoc(tab.doc);
    const next = tabsRef.current.filter((t) => t.id !== tabId);
    applyTabs(next);
    if (activeIdRef.current === tabId) {
      const neighbor = next[Math.min(idx, next.length - 1)] ?? null;
      applyActive(neighbor ? neighbor.id : null);
      if (neighbor) pushNav({ view: "tab", tabId: neighbor.id });
      else pushNav({ view: "home" });
    }
    applyShowHome(false);
    // 同一批冷启动/多选中，文档内容校验（Office 解码等）是异步失败的：
    // 若恢复卡已在展示同批的其他失败，就把那张及它列出的失败并入本卡，确保一张卡列全，不隐藏其他失败。
    const prev = failureRef.current;
    const mergePrev = prev && Date.now() - prev.at < 15000 ? prev : null;
    const others = mergePrev
      ? [
          { name: mergePrev.name, path: mergePrev.path, message: mergePrev.message },
          ...(mergePrev.others ?? []),
        ].filter((o, i, arr) => o.path !== tab.doc.info.path && arr.findIndex((x) => x.path === o.path) === i)
      : undefined;
    applyFailure({
      path: tab.doc.info.path,
      name: tab.doc.info.name,
      kind: tab.doc.info.kind,
      message,
      at: Date.now(),
      others: others && others.length > 0 ? others : undefined,
    });
  }, []);

  const markProgress = useCallback((tabId: string, position: string) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    const next = updateRecentPosition(recentRef.current, tab.doc.info.path, position);
    if (next === recentRef.current) return;
    applyRecent(next);
  }, []);

  /* ---------------- 打开文件队列（冷启动 / 二启 / 拖入 / 选择器共用） ---------------- */

  const openPaths = useCallback((paths: string[]): Promise<void> => {
    const list = paths.filter((p) => typeof p === "string" && p.length > 0);
    if (list.length === 0) return Promise.resolve();
    const task = openChainRef.current
      .then(async () => {
        const failures: FailureInfo[] = [];
        for (const p of list) {
          let opened: OpenedDocument;
          try {
            opened = await api.openDocumentByPath(p);
          } catch (e) {
            const msg = errorMessage(e);
            failures.push({
              path: p,
              name: splitPath(p).name,
              kind: kindFromName(p),
              message: msg,
              detail: msg,
              at: Date.now(),
            });
            continue;
          }
          const kind = normalizeKind(opened.kind);
          const name = opened.name || splitPath(p).name;
          const fullPath = opened.path || p;
          if (!SUPPORTED_KINDS.includes(kind)) {
            void api.releaseDocument(opened.docId).catch(() => {});
            failures.push({
              path: fullPath,
              name,
              kind,
              message: unsupportedMessage(name),
              detail: `后端返回的 kind = ${opened.kind}`,
              at: Date.now(),
            });
            continue;
          }
          attachHandle({
            docId: opened.docId,
            info: { path: fullPath, name, kind, size: opened.size, pages: opened.pages, fingerprint: opened.fingerprint },
            pageSizes: opened.pageSizes,
          });
        }
        if (failures.length > 0) {
          // 单个失败不吞掉后续文件：成功的已经打开；失败的全部列在一张恢复卡上（主失败 + 其余文件清单）
          const primary = failures[failures.length - 1];
          const others = failures.slice(0, -1).map((f) => ({ name: f.name, path: f.path, message: f.message }));
          applyFailure({ ...primary, others: others.length > 0 ? others : undefined });
        }
      })
      .catch((e) => {
        console.error("open queue error", e);
        toast(`打开文件失败：${errorMessage(e)}`);
      });
    openChainRef.current = task;
    return task;
  }, []);

  /** 浏览器预览：把本地 File 变成合成快照（docId 为负数，不经过 Rust）。 */
  const openWebFiles = useCallback((files: File[]) => {
    const failures: FailureInfo[] = [];
    for (const file of files) {
      const kind = kindFromName(file.name);
      if (!SUPPORTED_KINDS.includes(kind)) {
        failures.push({
          path: file.name,
          name: file.name,
          kind,
          message: unsupportedMessage(file.name),
          detail: `浏览器预览：${file.name}（${file.size} B）`,
          at: Date.now(),
        });
        continue;
      }
      attachHandle({
        docId: nextSyntheticDocId(),
        info: { path: file.name, name: file.name, kind, size: file.size },
        file,
      });
    }
    if (failures.length > 0) {
      const primary = failures[failures.length - 1];
      const others = failures.slice(0, -1).map((f) => ({ name: f.name, path: f.path, message: f.message }));
      applyFailure({ ...primary, others: others.length > 0 ? others : undefined });
    }
  }, []);

  const pickFiles = useCallback(() => {
    if (!isTauri) {
      fileInputRef.current?.click();
      return;
    }
    void (async () => {
      try {
        const list = await api.pickFiles();
        if (list.length > 0) await openPaths(list);
      } catch (e) {
        toast(`打开文件选择器失败：${errorMessage(e)}`);
      }
    })();
  }, []);

  const openDemo = useCallback(() => {
    const file = new File([SAMPLE_MD], SAMPLE_NAME, { type: "text/markdown" });
    openWebFiles([file]);
  }, []);

  /* ---------------- 标签页与视图切换 ---------------- */

  const selectTab = useCallback((id: string) => {
    if (!tabsRef.current.some((t) => t.id === id)) return;
    applyActive(id);
    applyShowHome(false);
    applyFailure(null);
    pushNav({ view: "tab", tabId: id });
  }, []);

  const closeTab = useCallback((tabId: string) => {
    const idx = tabsRef.current.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const closing = tabsRef.current[idx];
    cleanupDoc(closing.doc);
    const next = tabsRef.current.filter((t) => t.id !== tabId);
    applyTabs(next);
    if (activeIdRef.current === tabId) {
      const neighbor = next[Math.min(idx, next.length - 1)] ?? null;
      applyActive(neighbor ? neighbor.id : null);
      if (neighbor) {
        pushNav({ view: "tab", tabId: neighbor.id });
      } else {
        applyShowHome(true);
        applyFailure(null);
        pushNav({ view: "home" });
      }
    }
  }, []);

  const goHome = useCallback(() => {
    applyShowHome(true);
    applyFailure(null);
    setSettingsOpen(false);
    pushNav({ view: "home" });
  }, []);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const backFromFailure = useCallback(() => {
    applyFailure(null);
    if (!showHomeRef.current && tabsRef.current.length === 0) {
      applyShowHome(true);
      pushNav({ view: "home" });
    }
    if (!showHomeRef.current && activeIdRef.current === null && tabsRef.current.length > 0) {
      const last = tabsRef.current[tabsRef.current.length - 1].id;
      applyActive(last);
      pushNav({ view: "tab", tabId: last });
    }
  }, []);

  const retryFailure = () => {
    if (!failure) return;
    setRetrying(true);
    void openPaths([failure.path]).finally(() => setRetrying(false));
  };

  const pickAnotherFromFailure = () => {
    applyFailure(null);
    if (!isTauri && tabsRef.current.length === 0) applyShowHome(true);
    pickFiles();
  };

  /* ---------------- 最近记录操作 ---------------- */

  const openRecent = useCallback((path: string) => {
    void openPaths([path]);
  }, []);

  const removeRecent = useCallback((path: string) => {
    applyRecent(removeRecentEntry(recentRef.current, path));
    removeThumb(path);
  }, []);

  const clearRecent = useCallback(() => {
    applyRecent([]);
    clearThumbs();
  }, []);

  /* ---------------- 启动：待打开队列、二启唤醒、拖放 ---------------- */

  useEffect(() => {
    let disposed = false;
    const unsubs: Array<() => void> = [];

    (async () => {
      if (!isTauri) {
        if (!disposed) setPhase("app");
        return;
      }
      const drain = async (): Promise<number> => {
        try {
          const files = await api.takePendingFiles();
          if (!disposed && files.length > 0) {
            setPhase("app");
            await openPaths(files);
          }
          return files.length;
        } catch (e) {
          console.error("take pending files failed", e);
          return 0;
        }
      };

      try {
        // 先挂监听再取队列：事件只负责唤醒，路径永远从队列取，不会重复也不会丢
        unsubs.push(await api.onOpenFiles(() => void drain()));
        unsubs.push(
          await api.onDragDrop({
            onDrop: (paths) => {
              dragDepthRef.current = 0;
              setDragging(false);
              void openPaths(paths);
            },
            onEnter: () => setDragging(true),
            onLeave: () => setDragging(false),
          }),
        );
      } catch (e) {
        console.error("bootstrap listeners failed", e);
      }

      await drain();
      // 空启动直接进首页：首次引导不再挡在第一屏（旧版引导保留在「设置」里按需打开）
      if (!disposed) setPhase("app");
    })();

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 浏览器预览模式：HTML5 拖放（支持多文件）与落点提示
  useEffect(() => {
    if (isTauri) return;
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDragLeave = () => {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) openWebFiles(files);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [openWebFiles]);

  // 全局快捷键：Ctrl+O 打开、Ctrl+W 关闭当前标签、Ctrl+Tab 切换标签
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phaseRef.current !== "app" || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "o") {
        e.preventDefault();
        pickFiles();
        return;
      }
      if (key === "w" && !e.shiftKey) {
        e.preventDefault();
        const id = activeIdRef.current;
        if (id && !showHomeRef.current && !failureRef.current) closeTab(id);
        return;
      }
      if (key === "tab") {
        const list = tabsRef.current;
        if (list.length === 0) return;
        e.preventDefault();
        const dir = e.shiftKey ? -1 : 1;
        const idx = list.findIndex((t) => t.id === activeIdRef.current);
        let next: Tab | undefined;
        if (showHomeRef.current || idx < 0) next = dir > 0 ? list[0] : list[list.length - 1];
        else next = list[(idx + dir + list.length) % list.length] ?? list[0];
        if (next) selectTab(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------------- 渲染 ---------------- */

  const showHomeView = showHome || tabs.length === 0;
  const tabsVisible = phase === "app" && !showHomeView && !failure && !settingsOpen;
  const canGoBack = tabs.length > 0 && !showHomeView;
  const titleTabs = tabs.map((t) => ({
    id: t.id,
    name: t.doc.info.name,
    kind: t.doc.info.kind,
    path: t.doc.info.path,
  }));

  return (
    <div className="app" data-phase={phase} data-view={showHomeView ? "home" : "reader"}>
      {phase === "app" && showHomeView && !failure && !settingsOpen ? (
        <Home
          recent={isTauri ? recent : []}
          preview={preview}
          onOpenFile={pickFiles}
          onOpenRecent={openRecent}
          onRemoveRecent={removeRecent}
          onClearRecent={clearRecent}
          onOpenSettings={openSettings}
          onOpenDemo={isTauri ? undefined : openDemo}
          openTabs={titleTabs}
          onSelectTab={selectTab}
          onBack={goBack}
          onForward={goForward}
          canBack={canBack}
          canForward={canForward}
        />
      ) : null}

      <div className={`tabs-layer ${tabsVisible ? "" : "is-hidden"}`} inert={!tabsVisible}>
        {tabs.map((tab) => (
          <MemoReader
            key={tab.id}
            tabId={tab.id}
            doc={tab.doc}
            active={tabsVisible && tab.id === activeTabId}
            nonce={tab.nonce}
            onPresented={markPresented}
            onFailed={markFailed}
            onPickFile={pickFiles}
            onOpenSettings={openSettings}
            onToast={toast}
            onProgress={markProgress}
            tabs={titleTabs}
            activeTabId={activeTabId}
            onHome={goHome}
            onSelectTab={selectTab}
            onCloseTab={closeTab}
            onBack={goBack}
            onForward={goForward}
            canBack={canBack}
            canForward={canForward}
          />
        ))}
      </div>

      {phase === "app" && failure ? (
        <div className="screen overlay-screen is-active">
          <PlainTitlebar title="打开文件遇到问题" onHome={goHome} />
          <RecoveryCard
            failure={failure}
            canGoBack={canGoBack}
            canRetry={isTauri}
            busy={retrying}
            onRetry={retryFailure}
            onPickAnother={pickAnotherFromFailure}
            onBack={backFromFailure}
          />
        </div>
      ) : null}

      {phase === "app" && settingsOpen && !failure ? (
        <div className="screen overlay-screen is-active">
          <PlainTitlebar title="设置" onHome={closeSettings} />
          <Settings onClose={closeSettings} />
        </div>
      ) : null}

      {phase === "boot" ? (
        <div className="screen overlay-screen is-active">
          <PlainTitlebar onHome={() => {}} />
          <div className="boot" role="status">
            <span className="spinner" />
            <span>Quire</span>
          </div>
        </div>
      ) : null}

      {dragging ? (
        <div className="drop-overlay" role="status" aria-live="polite">
          <span>松开鼠标，用 Quire 打开这些文件</span>
          <small>只读 · 离线 · 不改原件</small>
        </div>
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        accept=".pdf,.docx,.pptx,.xlsx,.md,.markdown,.mdown,.mkd,.txt"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) openWebFiles(files);
          e.target.value = "";
        }}
      />

      {storageUnsaved ? (
        <div className="unsaved-banner" role="status" aria-live="polite" data-testid="unsaved-notice">
          {otherUnsaved ? (
            <div className="unsaved-line">
              <span>本地保存失败：更改仅保留在本次会话，未写入磁盘。请检查磁盘空间或权限。</span>
              <button type="button" className="banner-btn" data-testid="retry-save" onClick={retryAllStorage}>
                重试保存
              </button>
            </div>
          ) : null}
          {progUnsaved ? (
            <div className="unsaved-line" data-testid="progress-unsaved-notice">
              <span>
                {progStatus.readBlocked
                  ? "阅读进度未保存：读取旧记录失败，已暂停写入以保护其他文档的进度；当前阅读位置仅保留在本次会话。"
                  : "阅读进度未保存：当前阅读位置仅保留在本次会话，未写入磁盘。"}
              </span>
              <button type="button" className="banner-btn" data-testid="retry-save" onClick={retryAllStorage}>
                重试保存
              </button>
            </div>
          ) : null}
          {progCorrupt ? (
            <div className="unsaved-line" data-testid="progress-recovery-notice">
              <span>阅读进度数据损坏，原始内容已保留、尚未覆盖。可先备份原始数据，再重置为新的进度表。</span>
              <button type="button" className="banner-btn" data-testid="progress-repair" onClick={repairProgress}>
                备份并重置进度
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}