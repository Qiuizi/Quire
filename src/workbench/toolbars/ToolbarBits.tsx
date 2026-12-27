import type { ReactNode } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { IconInfo, IconSearch, IconSettings } from "../../components/icons";
import { useLayout, toggleInspectorTab } from "../../stores/layoutStore";
import { setSearch, useTabView } from "../../stores/viewerStore";

export function ToolbarBtn({
  active,
  disabled,
  title,
  onClick,
  children,
  className = "",
}: {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`wb-tb-btn${active ? " is-active" : ""}${className ? ` ${className}` : ""}`}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function ToolbarSep() {
  return <span className="wb-tb-sep" aria-hidden="true" />;
}

export function RightActions({
  tabId,
  adapter,
  onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const view = useTabView(tabId);
  const layout = useLayout();
  const caps = adapter.capabilities;
  return (
    <>
      {caps.search ? (
        <ToolbarBtn
          active={view.searchOpen}
          title="在文档中查找"
          onClick={() => setSearch(tabId, { searchOpen: !view.searchOpen })}
        >
          <IconSearch size={15} />
        </ToolbarBtn>
      ) : null}
      {caps.typography ? (
        <ToolbarBtn
          active={layout.rightOpen && layout.inspectorTab === "typography"}
          title="排印与纸感"
          onClick={() => toggleInspectorTab("typography")}
        >
          <span className="wb-aa">Aa</span>
        </ToolbarBtn>
      ) : null}
      <ToolbarBtn
        active={layout.rightOpen && layout.inspectorTab === "info"}
        title="文档信息"
        onClick={() => toggleInspectorTab("info")}
      >
        <IconInfo size={15} />
      </ToolbarBtn>
      <ToolbarBtn title="设置" onClick={onOpenSettings}>
        <IconSettings size={15} />
      </ToolbarBtn>
    </>
  );
}