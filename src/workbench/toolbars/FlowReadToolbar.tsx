import { IconMinus, IconPlus, IconSidebar } from "../../components/icons";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  setAppearance,
  useAppearance,
} from "../../stores/appearanceStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import { RightActions, ToolbarBtn, ToolbarSep } from "./ToolbarBits";
import { useEditState } from "../../stores/editStore";
import ModeSwitch from "./ModeSwitch";
import MarkdownEditToolbar from "./MarkdownEditToolbar";
import { closeSplit, toggleSyncScroll, useSplit } from "../../stores/splitStore";

export default function FlowReadToolbar({
  tabId,
  adapter,
  onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const layout = useLayout();
  const appearance = useAppearance();
  const edit = useEditState(tabId);
  const split = useSplit();
  if (edit.editing) {
    return <MarkdownEditToolbar tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />;
  }
  const setFont = (delta: number) => {
    const next = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, appearance.fontSize + delta));
    setAppearance({ fontSize: next });
  };

  return (
    <>
      <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}>
        <IconSidebar size={15} />
      </ToolbarBtn>
      <span className="wb-tb-title">{adapter.handle.path.split(/[\\/]/).pop()}</span>
      <ToolbarSep />
      <ToolbarBtn title="减小字号" disabled={appearance.fontSize <= FONT_SIZE_MIN} onClick={() => setFont(-1)}>
        <IconMinus size={14} />
      </ToolbarBtn>
      <span className="wb-tb-zoom" title="正文字号">{appearance.fontSize}px</span>
      <ToolbarBtn title="增大字号" disabled={appearance.fontSize >= FONT_SIZE_MAX} onClick={() => setFont(1)}>
        <IconPlus size={14} />
      </ToolbarBtn>
      <div className="wb-tb-spacer" />
      {split.splitTabId ? (
        <>
          <ToolbarBtn active={split.syncScroll} title={split.syncScroll ? "同步滚动：开" : "同步滚动：关"} onClick={toggleSyncScroll}>
            同步滚动
          </ToolbarBtn>
          <ToolbarBtn title="退出分屏" onClick={closeSplit}>退出分屏</ToolbarBtn>
        </>
      ) : null}
      <ModeSwitch tabId={tabId} adapter={adapter} />
      <RightActions tabId={tabId} adapter={adapter} onOpenSettings={onOpenSettings} />
    </>
  );
}