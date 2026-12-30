import { IconChevronLeft, IconChevronRight, IconSidebar } from "../../components/icons";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import { useTabView } from "../../stores/viewerStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import { useEditState } from "../../stores/editStore";
import { RightActions, ToolbarBtn, ToolbarSep } from "./ToolbarBits";
import ModeSwitch from "./ModeSwitch";
import XlsxEditToolbar from "./XlsxEditToolbar";
import XlsxRecalcPill from "./XlsxRecalcPill";

export default function OfficeReadToolbar({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const layout = useLayout();
  const view = useTabView(tabId);
  const edit = useEditState(tabId);
  const pageNav = adapter.capabilities.pageNavigation;
  const page = view.page ?? 0;
  const total = view.pageCount ?? 0;

  if (adapter.capabilities.cellEdit && edit.editing) {
    return <XlsxEditToolbar tabId={tabId} adapter={adapter} />;
  }

  if (adapter.capabilities.cellEdit && adapter.kind === "xlsx") {
    return (
      <>
        <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></ToolbarBtn>
        <span className="wb-tb-title">{adapter.handle.path.split(/[\\/]/).pop()}</span>
        <XlsxRecalcPill tabId={tabId} adapter={adapter} />
        <div className="wb-tb-spacer" />
        <ModeSwitch tabId={tabId} adapter={adapter} />
        <RightActions tabId={tabId} adapter={adapter} />
      </>
    );
  }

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
      {adapter.kind === "pptx" ? (
        <ToolbarBtn
          title="从当前页开始放映（全屏，Esc 退出）"
          onClick={() => window.dispatchEvent(new CustomEvent("quire:start-presenter", { detail: { startIndex: page } }))}
        >
          放映
        </ToolbarBtn>
      ) : null}
      <ModeSwitch tabId={tabId} adapter={adapter} />
      <RightActions tabId={tabId} adapter={adapter} />
    </>
  );
}
