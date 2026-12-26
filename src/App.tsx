import { memo, useCallback, useEffect, useRef, useState } from "react";
import Onboarding from "./onboarding/Onboarding";
import Home from "./reader/Home";
import Reader from "./reader/Reader";
import RecoveryCard, { type FailureInfo } from "./reader/RecoveryCard";
import Titlebar from "./components/Titlebar";
import { SAMPLE_MD, SAMPLE_NAME } from "./reader/sample";
import {
  type DocHandle,
  type DocKind,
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
  MAX_RECENT,
  normalizeRecent,
  recordRecent,
  removeRecent as removeRecentEntry,
  samePath,
  updateRecentPosition,
  type RecentEntry,
} from "./lib/recent";
import { pdfRender } from "./pdf/pdfRender";

type Phase = "boot" | "onboarding" | "app";

const ONBOARD_KEY = "quire.onboarded.v1";
const RECENT_KEY = "quire.recent.v1";
const MAX_TABS = 12;

interface Tab {
  id: string;
  doc: DocHandle;
  status: "loading" | "presented";
  nonce: number;
}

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

function persistRecent(list: RecentEntry[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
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
  const onboardedRef = useRef<boolean>(false);
  onboardedRef.current = (() => {
    try {
      return !!localStorage.getItem(ONBOARD_KEY);
    } catch {
      return false;
    }
  })();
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
    if (persist) persistRecent(next);
  };

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3400);
  }, []);

  /** 把一个已建立的快照挂到标签页上：同路径的标签原地换新快照，否则新开标签。 */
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
            info: { path: fullPath, name, kind, size: opened.size, pages: opened.pages },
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
  }, []);

  const closeTab = useCallback((tabId: string) => {
    const idx = tabsRef.current.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    cleanupDoc(tabsRef.current[idx].doc);
    const next = tabsRef.current.filter((t) => t.id !== tabId);
    applyTabs(next);
    if (activeIdRef.current === tabId) {
      const neighbor = next[Math.min(idx, next.length - 1)] ?? null;
      applyActive(neighbor ? neighbor.id : null);
      if (!neighbor) applyShowHome(true);
    }
  }, []);

  const goHome = useCallback(() => {
    applyShowHome(true);
    applyFailure(null);
  }, []);

  const openSettings = useCallback(() => {
    setPhase("onboarding");
  }, []);

  const backFromFailure = useCallback(() => {
    applyFailure(null);
    if (!showHomeRef.current && tabsRef.current.length === 0) applyShowHome(true);
    if (!showHomeRef.current && activeIdRef.current === null && tabsRef.current.length > 0) {
      applyActive(tabsRef.current[tabsRef.current.length - 1].id);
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
  }, []);

  const clearRecent = useCallback(() => {
    applyRecent([]);
  }, []);

  /* ---------------- 启动：引导状态、待打开队列、二启唤醒、拖放 ---------------- */

  useEffect(() => {
    let disposed = false;
    const unsubs: Array<() => void> = [];
    const bootRef = onboardedRef;

    (async () => {
      if (!isTauri) {
        if (!disposed) setPhase(bootRef.current ? "app" : "onboarding");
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
        unsubs.push(await api.onDragDrop((paths) => void openPaths(paths)));
      } catch (e) {
        console.error("bootstrap listeners failed", e);
      }

      const n = await drain();
      if (!disposed && n === 0) {
        setPhase(bootRef.current ? "app" : "onboarding");
      }
    })();

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 浏览器预览模式：HTML5 拖放（支持多文件）
  useEffect(() => {
    if (isTauri) return;
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) openWebFiles(files);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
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
        const idx = list.findIndex((t) => t.id === activeIdRef.current);
        const dir = e.shiftKey ? -1 : 1;
        const next = list[(idx + dir + list.length) % list.length] ?? list[0];
        selectTab(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------------- 引导完成 / 跳过 ---------------- */

  const finishOnboarding = useCallback((exts: string[]) => {
    try {
      localStorage.setItem(ONBOARD_KEY, JSON.stringify({ at: Date.now(), exts }));
    } catch {
      /* ignore */
    }
    onboardedRef.current = true;
    setPhase("app");
  }, []);

  const skipOnboarding = useCallback(() => {
    try {
      if (!localStorage.getItem(ONBOARD_KEY)) {
        localStorage.setItem(ONBOARD_KEY, JSON.stringify({ at: Date.now(), exts: [], skipped: true }));
      }
    } catch {
      /* ignore */
    }
    onboardedRef.current = true;
    setPhase("app");
  }, []);

  /* ---------------- 渲染 ---------------- */

  const showHomeView = showHome || tabs.length === 0;
  const tabsVisible = phase === "app" && !showHomeView && !failure;
  const canGoBack = tabs.length > 0 && !showHomeView;

  return (
    <div className="app">
      <Titlebar
        phase={phase}
        tabs={tabs.map((t) => ({
          id: t.id,
          name: t.doc.info.name,
          kind: t.doc.info.kind,
          path: t.doc.info.path,
        }))}
        activeTabId={activeTabId}
        showHome={showHomeView}
        failureActive={!!failure}
        onHome={goHome}
        onSelectTab={selectTab}
        onCloseTab={closeTab}
        onOpenFile={pickFiles}
      />

      <div className="workspace">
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
            />
          ))}
        </div>

        {phase === "app" && showHomeView && !failure ? (
          <Home
            recent={isTauri ? recent : []}
            preview={preview}
            onOpenFile={pickFiles}
            onOpenRecent={openRecent}
            onRemoveRecent={removeRecent}
            onClearRecent={clearRecent}
            onOpenSettings={openSettings}
            onOpenDemo={isTauri ? undefined : openDemo}
          />
        ) : null}

        {phase === "app" && failure ? (
          <RecoveryCard
            failure={failure}
            canGoBack={canGoBack}
            canRetry={isTauri}
            busy={retrying}
            onRetry={retryFailure}
            onPickAnother={pickAnotherFromFailure}
            onBack={backFromFailure}
          />
        ) : null}

        {phase === "onboarding" ? (
          <Onboarding onFinish={finishOnboarding} onSkip={skipOnboarding} />
        ) : null}

        {phase === "boot" ? (
          <div className="boot" role="status">
            <span className="spinner" />
            <span>Quire</span>
          </div>
        ) : null}
      </div>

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

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}