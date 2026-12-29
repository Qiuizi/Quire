import { useEffect, useState } from "react";
import { IconSidebar } from "../../components/icons";
import { toggleInspectorTab, toggleLeft, useLayout } from "../../stores/layoutStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import {
  CODE_TOOLBAR_DEFAULT_STATE,
  codeToolbarKey,
  getCodeToolbarState,
  requestCodeToolbarState,
  subscribeCodeToolbarState,
  type CodeToolbarState,
} from "./codeToolbarState";

export { CODE_TOOLBAR_DEFAULT_STATE };
export type { CodeToolbarState };

export const CODE_TOOLBAR_CONTROLS = ["侧栏开关", "文件名", "语言", "保存状态", "阅读/编辑", "另存为", "保存", "检查器"] as const;

function codeCommand(cmd: string, key: string): void {
  window.dispatchEvent(new CustomEvent("quire:code-command", { detail: { cmd, key } }));
}

export function codeToolbarPill(state: CodeToolbarState): string {
  if (state.largeFile && !state.canEdit) return "只读锁定（大文件）";
  if (state.status === "保存中") return "保存中…";
  if (state.status === "保存失败") return "保存失败";
  if (state.editing) {
    if (state.status === "已保存") return "已保存";
    if (state.dirty || state.status === "未保存") return "未保存";
    return "编辑中";
  }
  if (state.status === "已保存") return "已保存";
  if (state.status === "未保存") return "未保存";
  return state.canEdit ? "可编辑" : "只读预览";
}

/** M3-Fix Row 2 code toolbar: path-keyed state sync (no missed first event), ≤ 10 controls. */
export default function CodeEditToolbar({ adapter }: { adapter: AdapterRuntime }) {
  const layout = useLayout();
  const key = codeToolbarKey(adapter.handle.path);
  const [state, setState] = useState<CodeToolbarState>(() => getCodeToolbarState(key) ?? CODE_TOOLBAR_DEFAULT_STATE);

  useEffect(() => {
    setState(getCodeToolbarState(key) ?? CODE_TOOLBAR_DEFAULT_STATE);
    const off = subscribeCodeToolbarState((k, s) => {
      if (k === key) setState(s);
    });
    const onLegacyState = (ev: Event) => {
      const d = (ev as CustomEvent<CodeToolbarState & { key?: string }>).detail;
      if (!d) return;
      if (d.key && d.key !== key) return;
      setState(d);
    };
    window.addEventListener("quire:code-state", onLegacyState);
    // Pull from the already-mounted CodeViewer, covering either sibling mount order.
    requestCodeToolbarState(key);
    return () => {
      off();
      window.removeEventListener("quire:code-state", onLegacyState);
    };
  }, [key]);

  const fileName = adapter.handle.path.split(/[\\/]/).pop() ?? "code.txt";
  const pill = codeToolbarPill(state);
  const pillState = state.status === "保存失败" || state.dirty || state.status === "未保存" ? "failed" : state.status === "已保存" ? "saved" : "idle";
  return (
    <div className="m3-code-toolbar" data-control-count={CODE_TOOLBAR_CONTROLS.length} data-max-controls={10} data-code-state={state.status}>
      <button type="button" className="wb-tb-btn" data-code-control="侧栏开关" title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></button>
      <span className="wb-tb-title" data-code-control="文件名" title={adapter.handle.path}>{fileName}</span>
      <span className="m3-code-lang" data-code-control="语言">{state.languageName}</span>
      <span className="m3-save-pill" data-code-control="保存状态" data-state={pillState}>{pill}</span>
      {state.canEdit ? (
        <>
          <button type="button" className="wb-tb-btn" data-code-control="阅读/编辑" title="切换阅读/编辑（Ctrl+E）" onClick={() => codeCommand("toggle-edit", key)}>{state.editing ? "阅读" : "编辑"}</button>
          <button type="button" className="wb-tb-btn" data-code-control="另存为" disabled={!state.editing} title="另存为新文件（Ctrl+Shift+S）" onClick={() => codeCommand("save-as", key)}>另存为</button>
          <button type="button" className="wb-tb-btn" data-code-control="保存" disabled={!state.editing} title="保存（Ctrl+S）" onClick={() => codeCommand("save", key)}>保存</button>
        </>
      ) : null}
      <button type="button" className="wb-tb-btn" data-code-control="检查器" title="文档信息" onClick={() => toggleInspectorTab("info")}>Aa</button>
    </div>
  );
}