import { forwardRef } from "react";
import { isTauri, winCtl } from "../platform";
import { useTheme } from "../lib/theme";
import type { HomeUi } from "../lib/homeUi";
import FileIcon from "./FileIcon";
import Logo from "./Logo";
import {
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSun,
  IconWinClose,
  IconWinMax,
  IconWinMin,
} from "./icons";

export type TitleTab = { id: string; name: string; kind: string; path: string };

/* ------------------------------------------------------------------ */
/* 窗口控制（自绘无边框窗口）                                             */
/* ------------------------------------------------------------------ */

export function WindowControls() {
  if (!isTauri) return <span className="tb-preview-badge">浏览器预览 · 模拟数据</span>;
  return (
    <div className="win-controls" data-no-drag>
      <button className="wc" type="button" aria-label="最小化" title="最小化" onClick={() => void winCtl.minimize()}>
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
      <button className="wc close" type="button" aria-label="关闭窗口" title="关闭" onClick={() => void winCtl.close()}>
        <IconWinClose />
      </button>
    </div>
  );
}

/** 顶栏一键切到另一个显式主题（浅→深，深→浅）；跟随系统的恢复在设置里。 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { resolved, toggle } = useTheme();
  const label = resolved === "dark" ? "切换到浅色主题" : "切换到深色主题";
  return (
    <button
      className={`icon-btn theme-toggle ${compact ? "is-compact" : ""}`}
      type="button"
      data-testid="theme-toggle"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      {resolved === "dark" ? <IconSun size={19} /> : <IconMoon size={19} />}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* 首页标题栏：后退 / 前进 · 搜索框 · 拖拽空白 · 主题切换 · 窗口控制         */
/* ------------------------------------------------------------------ */

export function HomeTitlebar({
  canBack,
  canForward,
  onBack,
  onForward,
  query,
  onQueryChange,
  searchInputRef,
  onOpenFile,
}: {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  query: HomeUi["query"];
  onQueryChange: (q: string) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onOpenFile: () => void;
}) {
  return (
    <header className="titlebar titlebar-home" data-tauri-drag-region>
      <div className="tb-nav" data-no-drag>
        <button
          className="icon-btn tb-navbtn"
          type="button"
          aria-label="后退"
          title="后退"
          disabled={!canBack}
          onClick={onBack}
        >
          <IconChevronLeft size={19} />
        </button>
        <button
          className="icon-btn tb-navbtn"
          type="button"
          aria-label="前进"
          title="前进"
          disabled={!canForward}
          onClick={onForward}
        >
          <IconChevronRight size={19} />
        </button>
      </div>

      <label className="home-search" data-no-drag>
        <IconSearch size={17} />
        <input
          ref={searchInputRef}
          className="home-search-input"
          type="search"
          value={query}
          placeholder="搜索文件"
          aria-label="搜索文件（按文件名、扩展名、目录）"
          data-testid="home-search"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              if (query) onQueryChange("");
              else e.currentTarget.blur();
            }
          }}
        />
        {query ? (
          <button
            className="home-search-clear"
            type="button"
            aria-label="清除搜索"
            title="清除搜索（Esc）"
            onClick={() => onQueryChange("")}
          >
            <IconClose size={12} />
          </button>
        ) : null}
      </label>

      <button
        className="icon-btn tb-open-btn"
        type="button"
        data-no-drag
        aria-label="打开文件"
        title="打开文件（Ctrl+O）"
        onClick={onOpenFile}
      >
        <IconPlus size={17} />
      </button>

      <div className="tb-drag" data-tauri-drag-region />

      <div className="tb-actions" data-no-drag>
        <ThemeToggle />
      </div>
      <WindowControls />
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* 阅读页标题栏：标签条（首页标签 / 文档标签 / 新建）+ 拖拽空白 + 窗口控制     */
/* ------------------------------------------------------------------ */

export function ReaderTitlebar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onOpenFile,
}: {
  tabs: TitleTab[];
  activeTabId: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenFile: () => void;
}) {
  return (
    <header className="titlebar titlebar-reader" data-tauri-drag-region>
      <div className="tb-tabs" role="tablist" aria-label="已打开的文档">
        {tabs.map((t) => {
          const active = t.id === activeTabId;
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
                tabIndex={active ? 0 : -1}
                onClick={() => onSelectTab(t.id)}
              >
                <FileIcon kind={t.kind} size={18} />
                <span className="tb-tab-name">{t.name}</span>
              </button>
              <button
                className="tb-tab-x"
                type="button"
                aria-label={`关闭 ${t.name}`}
                title="关闭标签页（Ctrl+W）"
                tabIndex={-1}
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
        <button className="tb-new" type="button" title="打开文件（Ctrl+O）" aria-label="打开文件" onClick={onOpenFile}>
          <IconPlus size={15} />
        </button>
      </div>

      <div className="tb-drag" data-tauri-drag-region />

      <WindowControls />
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* 纯标题栏：设置 / 恢复卡 / 启动等覆盖视图使用                            */
/* ------------------------------------------------------------------ */

export const PlainTitlebar = forwardRef<HTMLElement, { title?: string; onHome?: () => void }>(function PlainTitlebar(
  { title, onHome },
  ref,
) {
  return (
    <header className="titlebar titlebar-plain" ref={ref} data-tauri-drag-region>
      <button
        className="side-brand plain-brand"
        type="button"
        title="Quire · 返回首页"
        aria-label="返回首页"
        onClick={onHome}
      >
        <Logo size={24} />
        <span className="side-brand-name">Quire</span>
      </button>
      {title ? <span className="tb-crumb">{title}</span> : null}
      <div className="tb-drag" data-tauri-drag-region />
      <WindowControls />
    </header>
  );
});