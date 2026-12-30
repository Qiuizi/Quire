import { useEffect, useRef, useState } from "react";
import ErrorBoundary from "./ErrorBoundary";
import Workbench from "../workbench/Workbench";
import { useTheme } from "../stores/appearanceStore";
import {
  api,
  isTauri,
  onDragDropFiles,
  onOpenFiles,
  pickFiles,
  registerDroppedFiles,
} from "../services/system";
import { activateTab, closeTab, getWorkspace, openPath } from "../stores/workspaceStore";
import { setSearch } from "../stores/viewerStore";
import { togglePalette } from "../stores/commandPaletteStore";
import { libraryStore, setLibraryQuery } from "../stores/libraryStore";
import {
  getEditState,
  isTabDirty,
  loadEditSettings,
  onFileChangedEvent,
  requestCloseGuard,
  saveTab,
  saveTabAsCopy,
  setEditing,
} from "../stores/editStore";
import { setXlsxEditing, saveXlsxAs } from "../viewers/office/xlsxEditModel";
import type { FileChangedEventM2 } from "../services/contractM2";
import { ipcM3 } from "../services/ipcM3";
import { ipcM2 } from "../services/ipcM2";
import { mountOpenFilesRouter } from "../workbench/desktop/openFilesRouter";
import { showDialog, toast } from "../stores/notificationStore";
import { draftResidueNotice } from "../lib/draftCleanup";
import DropImportOverlay from "../workbench/overlays/DropImportOverlay";
import { runPrintForTab } from "../workbench/print/printMenu";
import { setDocxEditing, getDocxEdit } from "../stores/docxEditStore";
import { docxSaveAsFlow } from "../viewers/office/docxEditActions";

const ACCEPT = ".pdf,.docx,.pptx,.xlsx,.epub,.csv,.tsv,.md,.markdown,.mdown,.mkd,.txt,.rs,.py,.ts,.tsx,.js,.jsx,.go,.java,.json,.yaml,.yml,.toml,.xml,.html,.css,.sh,.sql";

export default function App() {
  useTheme();
  const [booted, setBooted] = useState(() => !isTauri);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const allowCloseRef = useRef(false);
  const closingRef = useRef(false);

  /* M2: library search box is now a command-palette entry; clear any stale persisted filter query. */
  useEffect(() => {
    if (libraryStore.get().query) setLibraryQuery("");
    void loadEditSettings();
    if (!isTauri) return;
    void ipcM2.draftResidueCleanup().then((report) => {
      const notice = draftResidueNotice(report);
      if (!notice) return;
      toast(notice.message, {
        actionLabel: "查看",
        onAction: () => showDialog({
          title: "旧版草稿残留",
          description: notice.paths.join("\n") || "没有可显示的路径",
          buttons: [{ label: "知道了", primary: true }],
        }),
      });
    }).catch(() => undefined);
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<FileChangedEventM2>("quire://file-changed", (ev) => onFileChangedEvent(ev.payload)).then((u) => {
        if (disposed) u();
        else unlisten = u;
      }),
    ).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  /* Window close / app quit: intercept dirty documents and reuse the shared three-way dialog. */
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const un = await win.onCloseRequested(async (event) => {
        if (allowCloseRef.current) return;
        const ws = getWorkspace();
        const dirtyTabs = ws.tabs.filter((t) => isTabDirty(t.id));
        if (dirtyTabs.length === 0) return;
        event.preventDefault();
        if (closingRef.current) return;
        closingRef.current = true;
        try {
          for (const tab of dirtyTabs) {
            if (!isTabDirty(tab.id)) continue;
            const choice = await requestCloseGuard(tab.id, tab.name, "window");
            if (choice !== "discard") return;
          }
          allowCloseRef.current = true;
          await win.destroy();
        } finally {
          closingRef.current = false;
        }
      });
      if (disposed) un();
      else unlisten = un;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  /* Startup: pending open queue, second-instance wake, Tauri drag-drop. */
  useEffect(() => {
    let disposed = false;
    const unsubs: Array<() => void> = [];
    let routerDispose: (() => void) | null = null;
    if (!isTauri) return;
    const drain = async (): Promise<void> => {
      try {
        const files = await api.takePendingFiles();
        if (disposed) return;
        if (files.length > 0) {
          setBooted(true);
          for (const p of files) await openPath(p);
        }
      } catch (e) {
        console.warn("[quire] take pending files failed", e);
      }
    };
    void (async () => {
      unsubs.push(onOpenFiles(() => void drain()));
      unsubs.push(
        onDragDropFiles((paths) => {
          dragDepth.current = 0;
          setDragging(false);
          void ipcM3.libraryImport(paths, true).then((res) => {
            setDragging(false);
            toast(`已导入 ${res.imported.length} 个 · 重复 ${res.duplicates.length} 个 · 不支持 ${res.unsupported.length} 个`);
            window.dispatchEvent(new Event("quire:library-changed"));
          }).catch(() => { setDragging(false); toast("导入失败，原文件未被移动"); });
        }),
      );
      unsubs.push(() => { void routerDispose?.(); });
      routerDispose = await mountOpenFilesRouter(openPath, async (path) => {
        const ws = getWorkspace();
        const hit = ws.tabs.find((t) => t.path.toLowerCase() === path.toLowerCase());
        if (hit) activateTab(hit.id); else await openPath(path);
      });
      await drain();
      if (!disposed) setBooted(true);
    })();
    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
  }, []);

  /* Browser preview: HTML5 multi-file drag & drop. */
  useEffect(() => {
    if (isTauri) return;
    const onEnter = (e: DragEvent) => {
      e.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => e.preventDefault();
    const onLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const paths = registerDroppedFiles(files);
      for (const p of paths) void openPath(p);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  /* Global shortcuts: Ctrl+O, Ctrl+W, Ctrl+Tab, Ctrl+F, Ctrl+K. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      if (document.querySelector(".m2-modal-backdrop, .wb-dialog, .wb-modal-backdrop")) return;
      const k = e.key.toLowerCase();
      if (k === "e" && !e.shiftKey) {
        const ws = getWorkspace();
        const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
        if (!ws.showLibrary && tab?.adapter?.kind === "docx" && tab.adapter.capabilities.edit) {
          e.preventDefault();
          setDocxEditing(tab.id, !(getDocxEdit().active && getDocxEdit().activeTabId === tab.id));
        } else if (!ws.showLibrary && tab?.adapter?.capabilities.edit) {
          e.preventDefault();
          if (tab.adapter.capabilities.cellEdit) void setXlsxEditing(tab.id, !getEditState(tab.id).editing, tab.adapter);
          else void setEditing(tab.id, !getEditState(tab.id).editing, tab.adapter);
        }
      } else if (k === "s") {
        const ws = getWorkspace();
        const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
        if (!ws.showLibrary && tab?.adapter?.kind === "docx" && tab.adapter.capabilities.edit) {
          if (getDocxEdit().active && getDocxEdit().activeTabId === tab.id) {
            e.preventDefault();
            if (e.shiftKey) return; // DocxEditor handles Ctrl+Shift+S overwrite confirmation.
            void docxSaveAsFlow(tab.adapter);
          }
        } else if (!ws.showLibrary && tab?.adapter?.capabilities.edit) {
          e.preventDefault();
          if (tab.adapter.capabilities.cellEdit) {
            // XLSX Ctrl+S never overwrites the original: always opens the "save as new workbook" dialog.
            if (getEditState(tab.id).editing || isTabDirty(tab.id)) void saveXlsxAs(tab.id, tab.adapter);
          } else if (e.shiftKey) void saveTabAsCopy(tab.id);
          else if (getEditState(tab.id).editing || getEditState(tab.id).dirty) void saveTab(tab.id, "normal");
        }
      } else if (k === "k" && !e.shiftKey) {
        e.preventDefault();
        togglePalette();
      } else if (k === "o") {
        e.preventDefault();
        void pickFiles().then(async (paths) => {
          for (const p of paths) await openPath(p);
        });
      } else if (k === "w" && !e.shiftKey) {
        e.preventDefault();
        const ws = getWorkspace();
        if (!ws.showLibrary && ws.activeTabId) void closeTab(ws.activeTabId);
      } else if (k === "tab") {
        const ws = getWorkspace();
        if (ws.tabs.length === 0) return;
        e.preventDefault();
        const dir = e.shiftKey ? -1 : 1;
        const idx = Math.max(0, ws.tabs.findIndex((t) => t.id === ws.activeTabId));
        const next = ws.tabs[(idx + dir + ws.tabs.length) % ws.tabs.length];
        if (next) activateTab(next.id);
      } else if (k === "f") {
        const ws = getWorkspace();
        const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
        if (tab?.adapter?.capabilities.search && !ws.showLibrary) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("quire:close-transient-overlays"));
          setSearch(tab.id, { searchOpen: true });
        }
      } else if (k === "p" && !e.shiftKey) {
        const ws = getWorkspace();
        const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
        if (tab && !ws.showLibrary && tab.adapter) {
          e.preventDefault();
          void runPrintForTab(tab.adapter);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const onF5 = (e: KeyboardEvent) => {
      if (e.key !== "F5") return;
      const ws = getWorkspace();
      const tab = ws.tabs.find((t) => t.id === ws.activeTabId);
      if (ws.showLibrary || tab?.kind !== "pptx") return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("quire:start-presenter", { detail: { fromCurrent: e.shiftKey } }));
    };
    window.addEventListener("keydown", onF5);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", onF5); };
  }, []);

  if (!booted) {
    return (
      <div className="boot-screen" role="status">
        <span className="spinner" />
        <span>Quire</span>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <Workbench />
      <DropImportOverlay active={dragging} onImported={() => setDragging(false)} />
    </ErrorBoundary>
  );
}

export { ACCEPT };

