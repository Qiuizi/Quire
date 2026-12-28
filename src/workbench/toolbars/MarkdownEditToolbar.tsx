import { useEffect, useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import {
  saveTab, saveTabAsCopy, setEditViewMode, useEditState, type EditSaveState,
} from "../../stores/editStore";
import ModeSwitch from "./ModeSwitch";

type Cmd = { cmd: string; arg?: string };

function send(cmd: string, arg?: string): void {
  window.dispatchEvent(new CustomEvent<Cmd>("quire:edit-format", { detail: { cmd, arg } }));
}

function pillText(state: EditSaveState, dirty: boolean, readOnly: boolean): string {
  if (readOnly) return "只读锁定";
  switch (state) {
    case "saving": return "保存中…";
    case "saved": return "已保存";
    case "error": return "保存失败";
    case "conflict": return "有冲突";
    case "dirty": return "未保存 · Ctrl+S";
    default: return dirty ? "未保存 · Ctrl+S" : "已保存";
  }
}

/** M2-B Row 2 编辑态单行精简格式栏（总控件 ≤ 18，不换行）。 */
export default function MarkdownEditToolbar({
  tabId, adapter, onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const edit = useEditState(tabId);
  const isMd = adapter.kind === "markdown";
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < 1420);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const onPick = (kind: "style" | "list" | "insert") => (e: React.ChangeEvent<HTMLSelectElement>) => {
    const v = e.target.value;
    e.target.value = "";
    if (!v) return;
    if (kind === "style") {
      if (v === "p") send("paragraph");
      else send(v as "h1" | "h2" | "h3" | "h4");
    } else if (kind === "list") {
      send(v as "ul" | "ol" | "task");
    } else {
      send(v as "link" | "image" | "table");
    }
  };

  const pill = pillText(edit.saveState, edit.dirty, edit.readOnly);

  return (
    <>
      <button type="button" className="wb-tb-btn" title="撤销 (Ctrl+Z)" onClick={() => send("undo")}>↶</button>
      <button type="button" className="wb-tb-btn" title="重做 (Ctrl+Y)" onClick={() => send("redo")}>↷</button>
      <span className="wb-tb-sep" />
      {isMd && !narrow ? (
        <>
          <select className="m2-edit-select" title="段落样式" defaultValue="" onChange={onPick("style")} aria-label="段落样式">
            <option value="" disabled>样式</option>
            <option value="p">正文</option>
            <option value="h1">标题 1</option>
            <option value="h2">标题 2</option>
            <option value="h3">标题 3</option>
            <option value="h4">标题 4</option>
          </select>
          <button type="button" className="wb-tb-btn m2-fmt-b" title="加粗 Ctrl+B" onClick={() => send("bold")}>B</button>
          <button type="button" className="wb-tb-btn m2-fmt-i" title="斜体 Ctrl+I" onClick={() => send("italic")}>I</button>
          <button type="button" className="wb-tb-btn m2-fmt-u" title="下划线" onClick={() => send("underline")}>U</button>
          <button type="button" className="wb-tb-btn m2-fmt-s" title="删除线" onClick={() => send("strike")}>S</button>
          <button type="button" className="wb-tb-btn m2-fmt-code" title="行内代码" onClick={() => send("code")}>{"</>"}</button>
        </>
      ) : null}
      {isMd && narrow ? (
        <select className="m2-edit-select" title="样式与列表" defaultValue="" onChange={onPick("style")} aria-label="样式">
          <option value="" disabled>样式</option>
          <option value="p">正文</option>
          <option value="h1">标题 1</option>
          <option value="h2">标题 2</option>
          <option value="h3">标题 3</option>
          <option value="h4">标题 4</option>
        </select>
      ) : null}
      {isMd ? (
        <>
          {!narrow ? (
            <>
              <select className="m2-edit-select" title="列表" defaultValue="" onChange={onPick("list")} aria-label="列表">
                <option value="" disabled>列表</option>
                <option value="ul">无序列表</option>
                <option value="ol">有序列表</option>
                <option value="task">任务列表</option>
              </select>
              <button type="button" className="wb-tb-btn" title="引用" onClick={() => send("quote")}>❝</button>
              <select className="m2-edit-select" title="插入" defaultValue="" onChange={onPick("insert")} aria-label="插入">
                <option value="" disabled>插入</option>
                <option value="link">链接</option>
                <option value="image">图片</option>
                <option value="table">表格</option>
              </select>
            </>
          ) : (
            <>
              <select className="m2-edit-select" title="列表" defaultValue="" onChange={onPick("list")} aria-label="列表">
                <option value="" disabled>列表 ▾</option>
                <option value="ul">无序列表</option>
                <option value="ol">有序列表</option>
                <option value="task">任务列表</option>
              </select>
              <select className="m2-edit-select" title="插入" defaultValue="" onChange={onPick("insert")} aria-label="插入">
                <option value="" disabled>插入 ▾</option>
                <option value="link">链接</option>
                <option value="image">图片</option>
                <option value="table">表格</option>
              </select>
            </>
          )}
          <span className="wb-tb-sep" />
          <div className="m2-seg" role="tablist" aria-label="编辑视图">
            {(["wysiwyg", "split", "source"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={edit.viewMode === m}
                className={`m2-seg-btn ${edit.viewMode === m ? "active" : ""}`}
                onClick={() => setEditViewMode(tabId, m)}
              >
                {m === "wysiwyg" ? "所见" : m === "split" ? "双栏" : "源码"}
              </button>
            ))}
          </div>
        </>
      ) : null}
      <div className="wb-tb-spacer" />
      <button
        type="button"
        className={`m2-save-pill state-${edit.readOnly ? "readonly" : edit.saveState}`}
        title={edit.error ?? (edit.dirty ? "保存到原文件 (Ctrl+S)" : "已与磁盘同步；Ctrl+Shift+S 另存为副本")}
        disabled={edit.saveState === "saving" || edit.readOnly || edit.previewOnly}
        onClick={() => {
          if (edit.dirty || edit.saveState === "error") void saveTab(tabId);
          else if (edit.saveState === "saved" || edit.saveState === "idle") void saveTabAsCopy(tabId);
        }}
      >
        {pill}
      </button>
      <ModeSwitch tabId={tabId} adapter={adapter} />
      <button type="button" className="wb-tb-btn" title="设置" onClick={onOpenSettings} aria-label="设置">⚙</button>
    </>
  );
}