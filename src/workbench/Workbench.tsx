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
import LibraryView from "../library/LibraryView";
import Settings from "../settings/Settings";
import { useLayout, setLeftOpen, setRightOpen } from "../stores/layoutStore";
import { useWorkspace } from "../stores/workspaceStore";
import { useLibrary } from "../stores/libraryStore";
import { useTabView } from "../stores/viewerStore";
import { useTheme } from "../stores/appearanceStore";
import { openPalette } from "../stores/commandPaletteStore";
import { useViewportWidth } from "./useViewportWidth";

/** Five-slot workbench shell: Row1 tabs + Row2 context toolbar + left drawer + canvas + right inspector. */
export default function Workbench() {
  const ws = useWorkspace();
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
      <ContextToolbar tabId={activeId} onOpenSettings={() => setSettingsOpen(true)} />
      <div className="wb-body">
        {layout.leftOpen ? <LeftDrawer tabId={showLib ? null : activeTab!.id} onOpenSettings={() => setSettingsOpen(true)} /> : null}
        <div className="wb-canvas">
          {showLib ? (
            <LibraryView />
          ) : (
            <div className="wb-canvas-stack">
              {ws.tabs.map((t) => (
                <CanvasHost key={t.id} tabId={t.id} visible={t.id === activeId} />
              ))}
            </div>
          )}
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