import { useCallback, useEffect, useRef, useState } from "react";
import Onboarding from "./onboarding/Onboarding";
import Home, { type RecentEntry } from "./reader/Home";
import Reader from "./reader/Reader";
import Ribbon from "./components/Ribbon";
import Titlebar from "./components/Titlebar";
import { SAMPLE_MD, SAMPLE_NAME } from "./reader/sample";
import {
  type DocumentInfo,
  type OpenedDoc,
  api,
  isTauri,
  kindFromName,
} from "./platform";

type Phase = "boot" | "onboarding" | "app";

const ONBOARD_KEY = "quire.onboarded.v1";
const RECENT_KEY = "quire.recent.v1";
const MAX_RECENT = 6;

function loadRecent(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr as RecentEntry[];
    }
  } catch {
    /* ignore */
  }
  return [];
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [doc, setDoc] = useState<OpenedDoc | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [recent, setRecent] = useState<RecentEntry[]>(loadRecent);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2800);
  }, []);

  const openPath = useCallback(
    async (path: string) => {
      try {
        const info = await api.openDocumentByPath(path);
        setDoc({ info });
        setSidebarOpen(true);
        setPhase("app");
        setRecent((prev) => {
          const next: RecentEntry[] = [
            {
              path: info.path,
              name: info.name,
              kind: info.kind,
              size: info.size,
              at: Date.now(),
            },
            ...prev.filter((r) => r.path !== info.path),
          ].slice(0, MAX_RECENT);
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
          return next;
        });
      } catch (e) {
        toast(`打不开这个文件：${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [toast],
  );

  const openWebFile = useCallback((file: File) => {
    const kind = kindFromName(file.name);
    const info: DocumentInfo = {
      path: file.name,
      name: file.name,
      kind,
      size: file.size,
    };
    setDoc({ info, file });
    setSidebarOpen(true);
    setPhase("app");
  }, []);

  const pickFile = useCallback(async () => {
    if (!isTauri) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const path = await api.pickFile();
      if (path) await openPath(path);
    } catch (e) {
      toast(`打开文件失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [openPath, toast]);

  const closeDoc = useCallback(() => setDoc(null), []);

  // 启动：读首次设置状态；桌面端接管命令行文件、二次启动、拖放
  useEffect(() => {
    let disposed = false;
    const unsubs: Array<() => void> = [];

    (async () => {
      const onboarded = localStorage.getItem(ONBOARD_KEY);
      if (!disposed) setPhase(onboarded ? "app" : "onboarding");

      if (!isTauri) return;
      try {
        const pending = await api.takePendingFiles();
        if (pending.length) await openPath(pending[0]);

        const u1 = await api.onOpenFiles((files) => {
          if (files[0]) void openPath(files[0]);
        });
        const u2 = await api.onDragDrop((paths) => {
          if (paths[0]) void openPath(paths[0]);
        });
        if (disposed) {
          u1();
          u2();
        } else {
          unsubs.push(u1, u2);
        }
      } catch (e) {
        console.error("bootstrap failed", e);
      }
    })();

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
  }, [openPath]);

  // 浏览器预览模式：HTML5 拖放
  useEffect(() => {
    if (isTauri) return;
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f) openWebFile(f);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [openWebFile]);

  const finishOnboarding = (exts: string[]) => {
    localStorage.setItem(ONBOARD_KEY, JSON.stringify({ at: Date.now(), exts }));
    setPhase("app");
  };

  const skipOnboarding = () => {
    localStorage.setItem(
      ONBOARD_KEY,
      JSON.stringify({ at: Date.now(), exts: [], skipped: true }),
    );
    setPhase("app");
  };

  const openDemo = () => {
    const file = new File([SAMPLE_MD], SAMPLE_NAME, { type: "text/markdown" });
    setDoc({
      info: { path: SAMPLE_NAME, name: SAMPLE_NAME, kind: "md", size: file.size },
      file,
    });
    setSidebarOpen(true);
    setPhase("app");
  };

  const docKey = doc
    ? `${doc.info.path}:${doc.file ? doc.file.lastModified : "disk"}`
    : "";

  return (
    <div className="app">
      <Titlebar phase={phase} doc={doc} onHome={closeDoc} onCloseDoc={closeDoc} />

      <div className="shell">
        {phase === "app" ? (
          <Ribbon
            hasDoc={!!doc}
            sidebarOpen={sidebarOpen}
            onHome={closeDoc}
            onOpenFile={() => void pickFile()}
            onToggleSidebar={() => setSidebarOpen((v) => !v)}
            onOnboarding={() => setPhase("onboarding")}
          />
        ) : null}

        <div className="workspace">
          {phase === "boot" ? (
            <div className="boot">
              <span className="spinner" />
              <span>Quire</span>
            </div>
          ) : null}

          {phase === "onboarding" ? (
            <Onboarding onFinish={finishOnboarding} onSkip={skipOnboarding} />
          ) : null}

          {phase === "app" && doc ? (
            <Reader key={docKey} doc={doc} sidebarOpen={sidebarOpen} />
          ) : null}

          {phase === "app" && !doc ? (
            <Home
              recent={isTauri ? recent : []}
              onOpenFile={() => void pickFile()}
              onOpenRecent={(p) => void openPath(p)}
              onOpenDemo={isTauri ? undefined : openDemo}
            />
          ) : null}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept=".pdf,.docx,.pptx,.xlsx,.md,.markdown,.mdown,.mkd,.txt,.htm,.html"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) openWebFile(f);
          e.target.value = "";
        }}
      />

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}