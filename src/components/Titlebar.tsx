import { isTauri, kindMeta, winCtl } from "../platform";
import { IconClose, IconHome, IconPlus, IconWinClose, IconWinMax, IconWinMin } from "./icons";

export type TitleTab = { id: string; name: string; kind: string; path: string };

type Props = {
  phase: "boot" | "onboarding" | "app";
  tabs: TitleTab[];
  activeTabId: string | null;
  showHome: boolean;
  failureActive: boolean;
  onHome: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenFile: () => void;
};

/**
 * 无边框窗口的自绘标题栏：品牌（回首页）+ 真实文档标签页 + 新建打开 + 拖拽区 + 窗口控制。
 * 标签页始终保留：点首页或进入设置只切换工作区视图，不会关闭已打开的文档。
 */
export default function Titlebar({
  phase,
  tabs,
  activeTabId,
  showHome,
  failureActive,
  onHome,
  onSelectTab,
  onCloseTab,
  onOpenFile,
}: Props) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <button
        className="tb-brand"
        type="button"
        title="Quire · 返回首页（已打开的标签页会保留）"
        aria-label="返回首页"
        onClick={onHome}
      >
        <span className="tb-logo" aria-hidden="true">
          Q
        </span>
        <span className="tb-brand-name">Quire</span>
      </button>

      {phase === "onboarding" ? <span className="tb-crumb">设置引导</span> : null}

      {phase === "app" ? (
        <div className="tb-tabs" role="tablist" aria-label="已打开的文档">
          <button
            className={`tb-home-tab ${showHome && !failureActive ? "active" : ""}`}
            type="button"
            role="tab"
            aria-selected={showHome && !failureActive}
            title="首页"
            onClick={onHome}
          >
            <IconHome size={15} />
            <span>首页</span>
          </button>

          {tabs.map((t) => {
            const active = t.id === activeTabId && !showHome && !failureActive;
            const color = kindMeta(t.kind).color;
            return (
              <div
                key={t.id}
                className={`tb-tab ${active ? "active" : ""}`}
                title={`${t.path}\n点击切换 · × 关闭（Ctrl+W）`}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(t.id);
                  }
                }}
              >
                <button
                  className="tb-tab-main"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectTab(t.id)}
                >
                  <span className="tb-tab-dot" style={{ background: color }} aria-hidden="true" />
                  <span className="tb-tab-name">{t.name}</span>
                </button>
                <button
                  className="tb-tab-x"
                  type="button"
                  aria-label={`关闭 ${t.name}`}
                  title="关闭标签页（Ctrl+W）"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(t.id);
                  }}
                >
                  <IconClose size={11} />
                </button>
              </div>
            );
          })}

          <button
            className="tb-new"
            type="button"
            title="打开文件（Ctrl+O）"
            aria-label="打开文件"
            onClick={onOpenFile}
          >
            <IconPlus size={14} />
          </button>
        </div>
      ) : null}

      <div className="tb-drag" data-tauri-drag-region />

      {isTauri ? (
        <div className="win-controls">
          <button
            className="wc"
            type="button"
            aria-label="最小化"
            title="最小化"
            onClick={() => void winCtl.minimize()}
          >
            <IconWinMin />
          </button>
          <button
            className="wc"
            type="button"
            aria-label="最大化"
            title="最大化 / 还原"
            onClick={() => void winCtl.toggleMaximize()}
          >
            <IconWinMax />
          </button>
          <button
            className="wc close"
            type="button"
            aria-label="关闭窗口"
            title="关闭"
            onClick={() => void winCtl.close()}
          >
            <IconWinClose />
          </button>
        </div>
      ) : (
        <span className="tb-preview-badge">浏览器预览 · 模拟数据</span>
      )}
    </header>
  );
}