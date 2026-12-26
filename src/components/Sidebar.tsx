import Logo from "./Logo";
import { IconChevronsLeft, IconChevronsRight } from "./icons";
import lakeDay from "../assets/lake-day.svg";
import lakeNight from "../assets/lake-night.svg";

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

/** 侧栏底部山湖背景：日间蓝湖 / 夜间紫湖（两张同构图独立本地矢量素材）。不拦截鼠标。 */
export function LakeScene() {
  return (
    <div className="sidebar-lake" aria-hidden="true">
      <img className="lake lake-day" src={lakeDay} alt="" draggable={false} />
      <img className="lake lake-night" src={lakeNight} alt="" draggable={false} />
    </div>
  );
}