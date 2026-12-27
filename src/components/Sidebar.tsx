import Logo from "./Logo";
import { IconChevronsLeft, IconChevronsRight } from "./icons";

/**
 * 侧栏顶部品牌行：折页标志 + Quire（点按回首页）+ 折叠按钮。
 * 首页与阅读页共用，高度 52px，与内容区标题栏对齐。
 */
export function SidebarBrand({
  collapsed = false,
  onHome,
  onCollapse,
}: {
  collapsed?: boolean;
  onHome: () => void;
  onCollapse?: () => void;
}) {
  return (
    <div className="side-brand-row" data-tauri-drag-region>
      <button
        className="side-brand"
        type="button"
        title="Quire · 返回首页（已打开的标签页会保留）"
        aria-label="返回首页"
        onClick={onHome}
      >
        <Logo size={26} />
        {!collapsed ? <span className="side-brand-name">Quire</span> : null}
      </button>
      {onCollapse ? (
        <button
          className="side-collapse"
          type="button"
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          title={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-pressed={collapsed}
          onClick={onCollapse}
        >
          {collapsed ? <IconChevronsRight size={16} /> : <IconChevronsLeft size={16} />}
        </button>
      ) : null}
    </div>
  );
}

