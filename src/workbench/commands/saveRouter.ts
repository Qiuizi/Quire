import { getFocusedTabId, getSplit } from "../../stores/splitStore";
import { getWorkspace } from "../../stores/workspaceStore";
import { getDocxEdit } from "../../stores/docxEditStore";
import { docxOverwriteFlow, docxSaveAsFlow } from "../../viewers/office/docxEditActions";
import { saveXlsxAs } from "../../viewers/office/xlsxEditModel";
import { saveTab, saveTabAsCopy } from "../../stores/editStore";
import { codeToolbarKey } from "../../workbench/toolbars/codeToolbarState";
import { htmlToolbarKey } from "../../workbench/toolbars/htmlToolbarState";

export type SaveMode = "save" | "saveAs";

/** C: 按当前焦点分栏标签的 kind 分发到现有保存流程。 */
export async function saveFocused(mode: SaveMode = "save"): Promise<boolean> {
  const tabId = getFocusedTabId();
  if (!tabId) return false;
  const ws = getWorkspace();
  const rec = ws.tabs.find((t) => t.id === tabId);
  const adapter = rec?.adapter ?? null;
  if (!adapter) return false;
  if (adapter.kind === "docx") {
    const de = getDocxEdit();
    if (!de.active || de.activeTabId !== tabId) return false;
    if (mode === "saveAs") return docxOverwriteFlow();
    return docxSaveAsFlow(adapter);
  }
  if (adapter.kind === "xlsx" && adapter.capabilities.cellEdit) {
    return saveXlsxAs(tabId, adapter);
  }
  if (adapter.kind === "csv") {
    window.dispatchEvent(new CustomEvent("quire:csv-save-as", { detail: { tabId } }));
    return true;
  }
  if (adapter.kind === "html") {
    window.dispatchEvent(new CustomEvent("quire:html-command", { detail: { key: htmlToolbarKey(adapter.handle.path), cmd: mode === "saveAs" ? "save-as" : "save" } }));
    return true;
  }
  if (adapter.kind === "code") {
    window.dispatchEvent(new CustomEvent("quire:code-command", {
      detail: { cmd: mode === "saveAs" ? "save-as" : "save", key: codeToolbarKey(adapter.handle.path) },
    }));
    return true;
  }
  if (mode === "saveAs") return saveTabAsCopy(tabId);
  return saveTab(tabId, "normal");
}

export function focusedPaneLabel(): "左栏" | "右栏" | null {
  const sp = getSplit();
  if (!sp.splitTabId) return null;
  return getFocusedTabId() === sp.splitTabId ? "右栏" : "左栏";
}
