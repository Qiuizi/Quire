import type { AdapterRuntime } from "../../viewers/adapter";
import { setEditing, useEditState } from "../../stores/editStore";
import { setXlsxEditing } from "../../viewers/office/xlsxEditModel";

import { setDocxEditing, useDocxEdit } from "../../stores/docxEditStore";

/** [阅读 | 编辑] 分段胶囊。仅 capabilities.edit 为 true 的适配器显示。 */
export default function ModeSwitch({ tabId, adapter, className }: { tabId: string; adapter: AdapterRuntime; className?: string }) {
  const edit = useEditState(tabId);
  const docx = useDocxEdit();
  if (!adapter.capabilities.edit) return null;
  const editing = adapter.kind === "docx" ? docx.active && docx.activeTabId === tabId : edit.editing;
  const toggle = (on: boolean) => {
    if (adapter.kind === "docx") setDocxEditing(tabId, on);
    else if (adapter.capabilities.cellEdit) void setXlsxEditing(tabId, on, adapter);
    else void setEditing(tabId, on, adapter);
  };
  return (
    <div className={`m2-seg ${className ?? ""}`} role="tablist" aria-label="阅读与编辑模式">
      <button
        type="button"
        role="tab"
        aria-selected={!editing}
        className={`m2-seg-btn ${!editing ? "active" : ""}`}
        onClick={() => toggle(false)}
      >
        阅读
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={editing}
        className={`m2-seg-btn ${editing ? "active" : ""}`}
        onClick={() => toggle(true)}
      >
        编辑
      </button>
    </div>
  );
}