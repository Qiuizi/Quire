import { useEffect, useRef, useState, type CSSProperties } from "react";
import TitleTabBar from "./TitleTabBar";
import ContextToolbar from "./ContextToolbar";
import LeftDrawer from "./LeftDrawer";
import Inspector from "./Inspector";
import CanvasHost from "./CanvasHost";
import FindBar from "./overlays/FindBar";
import FindTicks from "./overlays/FindTicks";
import SelectionToolbar from "./overlays/SelectionToolbar";
import CommandPalette from "./overlays/CommandPalette";
import ToastHost from "./overlays/ToastHost";
import DialogHost from "./overlays/DialogHost";
import StorageBanner from "./StorageBanner";
import NewDocumentDialog from "./overlays/NewDocumentDialog";
import PrintExportDialog from "./overlays/PrintExportDialog";
import MarkdownExportDialog from "./overlays/MarkdownExportDialog";
import PdfNativeExportToast from "./overlays/PdfNativeExportToast";
import LibraryView from "../library/LibraryView";
import Settings from "../settings/Settings";
import { useLayout, setLeftOpen, setRightOpen } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useLibrary } from "../stores/libraryStore";
import { useTabView } from "../stores/viewerStore";
import { useTheme } from "../stores/appearanceStore";
import { openPalette } from "../stores/commandPaletteStore";
import { useViewportWidth } from "./useViewportWidth";
import SplitPaneHost from "./SplitPaneHost";
import UnsavedChangesDialog from "./overlays/UnsavedChangesDialog";
import PdfExportProgressToast from "./overlays/PdfExportProgressToast";
import { closeSplit, openSplit, useSplit } from "../stores/splitStore";
import { getSplitWorkspace, focusPane, setSplitState } from "../stores/splitWorkspaceStore";
import { getOrCreateCompanionNote } from "../stores/companionStore";
import { getWorkspace, openPath, activateTab } from "../stores/workspaceStore";
import { setEditViewMode } from "../stores/editStore";
import { toast } from "../stores/notificationStore";
import { samePath } from "../lib/recent";
import { enqueueCompanionQuote } from "./companion/companionQuoteBus";
import type { CompanionQuoteInput } from "./companion/companionQuote";

/** Five-slot workbench shell: Row1 tabs + Row2 context toolbar + left drawer + canvas + right inspector. */
export default function Workbench() {
  const [newDocOpen, setNewDocOpen] = useState(false);
  const [printTabId, setPrintTabId] = useState<string | null>(null);
  const [mdExportTabId, setMdExportTabId] = useState<string | null>(null);
  const ws = useWorkspace();
  useEffect(() => {
    const onMdExport = (ev: Event) => { const d = (ev as CustomEvent<{ tabId?: string }>).detail; const id = d?.tabId ?? getWorkspace().activeTabId; if (id) setMdExportTabId(id); };
    window.addEventListener("quire:open-markdown-export", onMdExport);
    return () => window.removeEventListener("quire:open-markdown-export", onMdExport);
  }, []);
  useEffect(() => {
    const onNew = () => setNewDocOpen(true);
    const onPrint = (ev: Event) => { const d = (ev as CustomEvent<{ tabId?: string }>).detail; const id = d?.tabId ?? getWorkspace().activeTabId; if (id) setPrintTabId(id); };
    window.addEventListener("quire:new-document", onNew);
    window.addEventListener("quire:open-print-preview", onPrint);
    return () => { window.removeEventListener("quire:new-document", onNew); window.removeEventListener("quire:open-print-preview", onPrint); };
  }, []);
  const layout = useLayout();
  const lib = useLibrary();
  useTheme();
  const width = useViewportWidth();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const prevW = useRef(width);

  useEffect(() => {
    if (window.innerWidth < 1280) setRightOpen(false);
    if (window.innerWidth < 1024) setLeftOpen(false);
  }, []);

  useEffect(() => {
    if (width < 1280 && prevW.current >= 1280) setRightOpen(false);
    if (width < 1024 && prevW.current >= 1024) setLeftOpen(false);
    prevW.current = width;
  }, [width]);

  /* Legacy "搜索标签页" entry points now open the unified M2 command palette. */
  useEffect(() => {
    const onOpenPalette = () => openPalette();
    window.addEventListener("quire:open-tab-search", onOpenPalette);
    return () => window.removeEventListener("quire:open-tab-search", onOpenPalette);
  }, []);

  const activeTab = ws.showLibrary ? null : (ws.tabs.find((t) => t.id === ws.activeTabId) ?? ws.tabs[0] ?? null);
  const showLib = ws.showLibrary || !activeTab;
  const activeId = showLib ? null : activeTab!.id;
  const view = useTabView(activeId);
  const adapter = activeTab?.adapter ?? null;
  const searchOpen = !showLib && !!adapter?.capabilities.search && view.searchOpen;
  const overlayLeft = width < 1024 && layout.leftOpen;
  const rightVisible = layout.rightOpen && (!showLib || Boolean(lib.selectedPath));
  const overlayRight = width < 1280 && rightVisible;

  const closeOverlays = () => {
    if (overlayRight) setRightOpen(false);
    else if (overlayLeft) setLeftOpen(false);
  };

  const split = useSplit();
  const slotWidth = width - (layout.leftOpen ? layout.leftWidth : 0) - (rightVisible ? layout.rightWidth : 0);
  const splitTab = !showLib && activeId && split.splitTabId && split.splitTabId !== activeId
    ? (ws.tabs.find((t) => t.id === split.splitTabId) ?? null)
    : null;
  const [dragSide, setDragSide] = useState(false);
  useEffect(() => {
    if (!split.splitTabId) return;
    if (split.splitTabId) {
      if (width < 1280 && !getSplitWorkspace().narrowDrawersSnapshot) {
        setSplitState({ mode: "split", narrowDrawersSnapshot: { leftOpen: layout.leftOpen, rightOpen: rightVisible } });
        if (layout.leftOpen) setLeftOpen(false);
        if (rightVisible) setRightOpen(false);
      }
    } else if (getSplitWorkspace().narrowDrawersSnapshot) {
      const snap = getSplitWorkspace().narrowDrawersSnapshot!;
      setSplitState({ mode: "single", narrowDrawersSnapshot: null });
      if (snap.leftOpen) setLeftOpen(true);
      if (snap.rightOpen) setRightOpen(true);
    }
  }, [split.splitTabId, width, layout.leftOpen, rightVisible]);

  useEffect(() => {
    const offKey = (e: KeyboardEvent) => {
      if (e.key === "F6" && !e.ctrlKey && !e.altKey && !e.metaKey && split.splitTabId) {
        e.preventDefault();
        const cur = document.querySelector(".m3-focus-pill")?.getAttribute("data-pane") === "primary" ? "secondary" : "primary";
        focusPane(cur);
      }
    };
    window.addEventListener("keydown", offKey);
    return () => window.removeEventListener("keydown", offKey);
  }, [split.splitTabId]);

  useEffect(() => {
    const onQuote = async (ev: Event) => {
      if (!activeId) return;
      const d = (ev as CustomEvent<{
        quote: string; docKey: string; docPath?: string; docTitle?: string;
        page?: number | null; spineIndex?: number | null; chapter?: string | null;
        docId: number; rev: number;
      }>).detail;
      if (!d) return;
      const sourceTabId = activeId;
      const payload: CompanionQuoteInput = {
        quote: d.quote, docKey: d.docKey, docPath: d.docPath ?? null, docTitle: d.docTitle,
        page: d.page ?? null, spineIndex: d.spineIndex ?? null, chapter: d.chapter ?? null,
      };
      try {
        const note = await getOrCreateCompanionNote(d.docKey);
        if (note) {
          await openPath(note.notePath);
          const noteRec = getWorkspace().tabs.find((t) => samePath(t.path, note.notePath));
          const noteTabId = noteRec?.id ?? null;
          // Keep the source document on the left, companion note on the right.
          if (getWorkspace().tabs.some((t) => t.id === sourceTabId)) activateTab(sourceTabId);
          if (noteTabId && noteTabId !== sourceTabId) {
            openSplit(noteTabId);
            setSplitState({ mode: "split", focusedPane: "secondary" });
          }
          if (noteTabId) {
            // M3-Fix: companion notes open as a single-column editor in split, never nested source+preview.
            setEditViewMode(noteTabId, "source", false);
            enqueueCompanionQuote(noteTabId, payload);
            const detail = { noteTabId, notePath: note.notePath, ...payload };
            window.setTimeout(() => {
              window.dispatchEvent(new CustomEvent("quire:companion-quote", { detail }));
            }, 80);
            toast("已将摘录引用到伴读笔记");
            return;
          }
        } else {
          toast("当前预览环境无法写入伴读笔记");
          return;
        }
      } catch { /* note creation failure is non-blocking */ }
      window.dispatchEvent(new CustomEvent("quire:companion-quote", { detail: d }));
    };
    window.addEventListener("quire:quote-to-companion", onQuote);
    return () => window.removeEventListener("quire:quote-to-companion", onQuote);
  }, [activeId]);

  const vars = {
    "--left-w": `${layout.leftWidth}px`,
    "--right-w": `${layout.rightWidth}px`,
  } as CSSProperties;

  return (
    <div
      className="wb"
      data-view={showLib ? "library" : "reader"}
      data-left-open={layout.leftOpen ? "true" : "false"}
      data-right-open={rightVisible ? "true" : "false"}
      style={vars}
    >
      <TitleTabBar />
      <ContextToolbar tabId={activeId} />
      <div className="wb-body">
        {layout.leftOpen ? <LeftDrawer tabId={showLib ? null : activeTab!.id} onOpenSettings={() => setSettingsOpen(true)} /> : null}
        <div
          className="wb-canvas"
          onDragOver={(e) => {
            if (showLib || slotWidth < 720) return;
            if (e.dataTransfer.types.includes("application/x-quire-tab")) {
              e.preventDefault();
              setDragSide(e.clientX > e.currentTarget.getBoundingClientRect().left + e.currentTarget.getBoundingClientRect().width / 2);
            }
          }}
          onDragLeave={() => setDragSide(false)}
          onDrop={(e) => {
            setDragSide(false);
            const id = e.dataTransfer.getData("application/x-quire-tab");
            if (!id || showLib || slotWidth < 720 || !activeId || id === activeId) return;
            const rect = e.currentTarget.getBoundingClientRect();
            if (e.clientX > rect.left + rect.width / 2) {
              e.preventDefault();
              openSplit(id);
            }
          }}
        >
          {showLib ? (
            <LibraryView />
          ) : splitTab && activeId ? (
            <SplitPaneHost
              primary={<CanvasHost tabId={activeId} visible />}
              secondary={<CanvasHost tabId={splitTab.id} visible />}
            />
          ) : (
            <div className="wb-canvas-stack">
              {ws.tabs.map((t) => (
                <CanvasHost key={t.id} tabId={t.id} visible={t.id === activeId} />
              ))}
            </div>
          )}
          {dragSide && !showLib ? <div className="m2-split-drop" aria-hidden="true" /> : null}
          {searchOpen && adapter && activeId ? (
            <>
              <FindBar tabId={activeId} adapter={adapter} />
              <FindTicks tabId={activeId} />
            </>
          ) : null}
        </div>
        {rightVisible ? <Inspector tabId={showLib ? null : activeTab!.id} /> : null}
        {overlayLeft || overlayRight ? (
          <button type="button" className="wb-backdrop" aria-label="关闭侧栏" onClick={closeOverlays} />
        ) : null}
      </div>

      <SelectionToolbar tabId={activeId} />
      {splitTab ? <SelectionToolbar key={splitTab.id} tabId={splitTab.id} /> : null}
      <PdfExportProgressToast adapter={adapter} />
      <UnsavedChangesDialog />
      {newDocOpen ? <NewDocumentDialog onClose={() => setNewDocOpen(false)} /> : null}
      {printTabId && (() => { const tr = ws.tabs.find((t) => t.id === printTabId); return tr?.adapter ? <PrintExportDialog adapter={tr.adapter} title={tr.name} onClose={() => setPrintTabId(null)} /> : null; })()}
      {mdExportTabId && (() => { const tr = ws.tabs.find((t) => t.id === mdExportTabId); return tr?.adapter ? <MarkdownExportDialog adapter={tr.adapter} onClose={() => setMdExportTabId(null)} /> : null; })()}
      <PdfNativeExportToast />
      <CommandPalette onOpenSettings={() => setSettingsOpen(true)} />
      <ToastHost />
      <DialogHost />
      <StorageBanner />

      {settingsOpen ? (
        <div className="wb-settings-overlay" role="dialog" aria-modal="true" aria-label="设置">
          <div className="wb-settings-shell">
            <Settings onClose={() => setSettingsOpen(false)} />
          </div>
        </div>
      ) : null}
    </div>
  );
}




