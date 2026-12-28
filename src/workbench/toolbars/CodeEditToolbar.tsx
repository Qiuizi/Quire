import { useEffect, useState } from "react";
import { IconSidebar } from "../../components/icons";
import { toggleInspectorTab, toggleLeft, useLayout } from "../../stores/layoutStore";
import type { AdapterRuntime } from "../../viewers/adapter";

export interface CodeToolbarState {
  languageName: string;
  canEdit: boolean;
  editing: boolean;
  status: string;
  largeFile: boolean;
}

export const CODE_TOOLBAR_DEFAULT_STATE: CodeToolbarState = {
  languageName: "代码", canEdit: false, editing: false, status: "只读预览", largeFile: false,
};

export const CODE_TOOLBAR_CONTROLS = ["侧栏开关", "文件名", "语言", "保存状态", "阅读/编辑", "另存为", "保存", "检查器"] as const;

function codeCommand(cmd: string): void {
  window.dispatchEvent(new CustomEvent("quire:code-command", { detail: { cmd } }));
}

/** M3-Wire Row 2 code toolbar: ≤ 10 controls, replaces the old in-view button bar. */
export default function CodeEditToolbar({ adapter }: { adapter: AdapterRuntime }) {
  const layout = useLayout();
  const [state, setState] = useState<CodeToolbarState>(CODE_TOOLBAR_DEFAULT_STATE);
  useEffect(() => {
    const onState = (ev: Event) => {
      const d = (ev as CustomEvent<CodeToolbarState>).detail;
      if (d) setState(d);
    };
    window.addEventListener("quire:code-state", onState);
    return () => window.removeEventListener("quire:code-state", onState);
  }, []);
  const fileName = adapter.handle.path.split(/[\\/]/).pop() ?? "code.txt";
  const pill = !state.canEdit && state.largeFile ? "只读锁定（大文件）" : state.status;
  return (
    <div className="m3-code-toolbar" data-control-count={CODE_TOOLBAR_CONTROLS.length} data-max-controls={10}>
      <button type="button" className="wb-tb-btn" data-code-control="侧栏开关" title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></button>
      <span className="wb-tb-title" data-code-control="文件名" title={adapter.handle.path}>{fileName}</span>
      <span className="m3-code-lang" data-code-control="语言">{state.languageName}</span>
      <span className="m3-save-pill" data-code-control="保存状态" data-state={state.status === "保存失败" ? "failed" : state.status === "已保存" ? "saved" : "idle"}>{pill}</span>
      {state.canEdit ? (
        <>
          <button type="button" className="wb-tb-btn" data-code-control="阅读/编辑" title="切换阅读/编辑（Ctrl+E）" onClick={() => codeCommand("toggle-edit")}>{state.editing ? "阅读" : "编辑"}</button>
          <button type="button" className="wb-tb-btn" data-code-control="另存为" disabled={!state.editing} title="另存为新文件（Ctrl+Shift+S）" onClick={() => codeCommand("save-as")}>另存为</button>
          <button type="button" className="wb-tb-btn" data-code-control="保存" disabled={!state.editing} title="保存（Ctrl+S）" onClick={() => codeCommand("save")}>保存</button>
        </>
      ) : null}
      <button type="button" className="wb-tb-btn" data-code-control="检查器" title="文档信息" onClick={() => toggleInspectorTab("info")}>Aa</button>
    </div>
  );
}