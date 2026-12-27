import { IconChevronLeft, IconChevronRight, IconSidebar } from "../../components/icons";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import { useTabView } from "../../stores/viewerStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import { RightActions, ToolbarBtn, ToolbarSep } from "./ToolbarBits";

export default function OfficeReadToolbar({
  tabId,
  adapter,
  onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const layout = useLayout();
  const view = useTabView(tabId);
  const pageNav = adapter.capabilities.pageNavigation;
  const page = view.page ?? 0;
  const total = view.pageCount ?? 0;

  return (
    <>
      <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}>
        <IconSidebar size={15} />
      </ToolbarBtn>
      <span className="wb-tb-title">{adapter.handle.path.split(/[\\/]/).pop()}</span>
      {pageNav ? (
        <>
          <ToolbarSep />
          <ToolbarBtn title="上一页" disabled={page <= 0} onClick={() => adapter.goToPage(page - 1)}>
            <IconChevronLeft size={15} />
          </ToolbarBtn>
          <span className="wb-tb-zoom">{total > 0 ? `${page + 1} / ${total}` : "—"}</span>
          <ToolbarBtn title="下一页" disabled={total <= 0 || page >= total - 1} onClick={() => adapter.goToPage(page + 1)}>
            <IconChevronRight size={15} />
          </ToolbarBtn>
        </>
      ) : null}
      <div className="wb-tb-spacer" />
      <RightActions tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />
    </>
  );
}