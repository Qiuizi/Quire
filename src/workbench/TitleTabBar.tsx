import Logo from "../components/Logo";
import Wordmark from "../components/Wordmark";
import FileIcon from "../components/FileIcon";
import { IconClose, IconSearch } from "../components/icons";
import { activateTab, closeTab, showLibrary, useWorkspace } from "../stores/workspaceStore";
import { togglePalette } from "../stores/commandPaletteStore";
import WindowControls from "./WindowControls";
import { isTabDirty, useEditGlobal } from "../stores/editStore";
import { openSplit } from "../stores/splitStore";
import { showDialog } from "../stores/notificationStore";

export default function TitleTabBar() {
  const ws = useWorkspace();
  useEditGlobal();
  const activeId = ws.showLibrary ? null : ws.activeTabId;

  return (
    <header className="wb-row1" data-tauri-drag-region>
      <div className="wb-row1-left" data-tauri-drag-region>
        <button type="button" className="wb-brand" title="Quire · 返回书库" aria-label="Quire · 返回书库" onClick={showLibrary}>
          <Logo size={20} />
          <span className="wb-brand-name"><Wordmark height={15} /></span>
        </button>
      </div>

      {ws.tabs.length > 0 ? (
        <div className="wb-tabstrip" data-tauri-drag-region>
          {ws.tabs.map((t) => {
            const active = t.id === activeId;
            const dirty = isTabDirty(t.id);
            return (
              <div
                key={t.id}
                className={`wb-tab${active ? " is-active" : ""}${t.status === "error" ? " is-error" : ""}${dirty ? " is-dirty" : ""}`}
                role="tab"
                aria-selected={active}
                title={dirty ? `${t.name} · 有未保存修改` : t.name}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-quire-tab", t.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  showDialog({
                    title: t.name,
                    description: "标签操作",
                    buttons: [
                      {
                        label: "分屏对照阅读",
                        primary: true,
                        onClick: () => {
                          if (ws.activeTabId === t.id) {
                            const other = ws.tabs.find((x) => x.id !== t.id);
                            if (other) openSplit(other.id);
                          } else if (ws.activeTabId) {
                            openSplit(t.id);
                          }
                        },
                      },
                      { label: "取消" },
                    ],
                  });
                }}
                onClick={() => activateTab(t.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void closeTab(t.id);
                  }
                }}
              >
                <FileIcon kind={t.path || t.name || t.legacyKind} size={14} className="wb-tab-icon" />
                <span className="wb-tab-name">{t.name}</span>
                {dirty ? <span className="wb-tab-dot" aria-hidden="true" /> : null}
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