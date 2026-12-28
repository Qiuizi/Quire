import Logo from "../components/Logo";
import FileIcon from "../components/FileIcon";
import { IconClose, IconSearch } from "../components/icons";
import { activateTab, closeTab, showLibrary, useWorkspace } from "../stores/workspaceStore";
import { togglePalette } from "../stores/commandPaletteStore";
import WindowControls from "./WindowControls";

export default function TitleTabBar() {
  const ws = useWorkspace();
  const activeId = ws.showLibrary ? null : ws.activeTabId;

  return (
    <header className="wb-row1" data-tauri-drag-region>
      <div className="wb-row1-left" data-tauri-drag-region>
        <button type="button" className="wb-brand" title="Quire · 返回书库" onClick={showLibrary}>
          <Logo size={20} />
          <span className="wb-brand-name">Quire</span>
        </button>
      </div>

      {ws.tabs.length > 0 ? (
        <div className="wb-tabstrip" data-tauri-drag-region>
          {ws.tabs.map((t) => {
            const active = t.id === activeId;
            return (
              <div
                key={t.id}
                className={`wb-tab${active ? " is-active" : ""}${t.status === "error" ? " is-error" : ""}`}
                role="tab"
                aria-selected={active}
                title={t.name}
                onClick={() => activateTab(t.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void closeTab(t.id);
                  }
                }}
              >
                <FileIcon kind={t.legacyKind} size={14} className="wb-tab-icon" />
                <span className="wb-tab-name">{t.name}</span>
                <button
                  type="button"
                  className="wb-tab-close"
                  aria-label={`关闭 ${t.name}`}
                  title="关闭标签"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(t.id);
                  }}
                >
                  <IconClose size={11} />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="wb-row1-drag" data-tauri-drag-region />
      )}

      <button
        type="button"
        className="wb-icon-btn wb-tab-search-btn wb-palette-btn"
        title="搜索文档、全文或命令 (Ctrl+K)"
        aria-label="打开命令面板"
        onClick={togglePalette}
      >
        <IconSearch size={14} />
      </button>

      <WindowControls />
    </header>
  );
}