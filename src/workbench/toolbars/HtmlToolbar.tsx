import { useEffect, useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import { ToolbarBtn, ToolbarSep } from "./ToolbarBits";
import { IconSidebar } from "../../components/icons";
import { HTML_TOOLBAR_DEFAULT, getHtmlToolbarState, htmlToolbarKey, sendHtmlCommand, type HtmlToolbarState } from "./htmlToolbarState";

export default function HtmlToolbar({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const layout = useLayout();
  const key = htmlToolbarKey(adapter.handle.path);
  const [st, setSt] = useState<HtmlToolbarState>(() => getHtmlToolbarState(key) ?? HTML_TOOLBAR_DEFAULT);
  useEffect(() => {
    const onState = (ev: Event) => {
      const d = (ev as CustomEvent<HtmlToolbarState & { key?: string }>).detail;
      if (d?.key === key) setSt(d);
    };
    window.addEventListener("quire:html-state", onState);
    return () => window.removeEventListener("quire:html-state", onState);
  }, [key]);
  const name = adapter.handle.path.split(/[\\/]/).pop() ?? "HTML";
  const cmd = (c: string) => sendHtmlCommand(key, c);
  return (
    <div className="html-toolbar" data-tab={tabId} style={{ display: "contents" }}>
      <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></ToolbarBtn>
      <span className="wb-tb-title">{name}</span>
      <div className="m2-seg" role="tablist" aria-label="HTML 视图">
        <button type="button" role="tab" aria-selected={st.view === "preview"} className={`m2-seg-btn ${st.view === "preview" ? "active" : ""}`} onClick={() => cmd("preview")}>预览</button>
        <button type="button" role="tab" aria-selected={st.view === "source"} className={`m2-seg-btn ${st.view === "source" ? "active" : ""}`} onClick={() => cmd("source")}>源码</button>
      </div>
      <ToolbarBtn title="在浏览器中打开（需确认）" onClick={() => cmd("open-browser")}>在浏览器中打开</ToolbarBtn>
      <ToolbarBtn active={st.editing} title="阅读/编辑" disabled={!st.canEdit} onClick={() => cmd("toggle-edit")}>{st.editing ? "阅读" : "编辑"}</ToolbarBtn>
      <ToolbarBtn title="另存为 HTML 副本" onClick={() => cmd("save-as")}>另存为</ToolbarBtn>
      <ToolbarBtn title="保存" onClick={() => cmd("save")} disabled={!st.editing || !st.dirty}>保存</ToolbarBtn>
      <ToolbarBtn title={st.showLineNumbers ? "隐藏行号" : "显示行号"} active={st.showLineNumbers} onClick={() => cmd("aa")}>Aa</ToolbarBtn>
      <ToolbarSep />
    </div>
  );
}
