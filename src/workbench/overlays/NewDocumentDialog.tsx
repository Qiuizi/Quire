import { useState } from "react";
import { isTauri, pickSavePath } from "../../services/system";
import { NEW_DOC_TYPES, defaultFileName, describeNewDocError, filtersForKind, numberedPath, type NewDocKind } from "../../services/contractV040";
import { ipcV040 } from "../../services/ipcV040";
import { openPath, getWorkspace } from "../../stores/workspaceStore";
import { toast } from "../../stores/notificationStore";
import { setEditing } from "../../stores/editStore";
import { setDocxEditing } from "../../stores/docxEditStore";
import { setXlsxEditing } from "../../viewers/office/xlsxEditModel";

export function enterNewDocEditing(tabId: string): void {
  const tab = getWorkspace().tabs.find((t) => t.id === tabId);
  const adapter = tab?.adapter;
  if (!adapter) return;
  if (adapter.kind === "docx") setDocxEditing(tabId, true);
  else if (adapter.kind === "xlsx") void setXlsxEditing(tabId, true, adapter);
  else if (adapter.kind === "markdown" || adapter.kind === "text") void setEditing(tabId, true, adapter);
}

export default function NewDocumentDialog({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<NewDocKind>("markdown");
  const [templateId, setTemplateId] = useState("blank");
  const [error, setError] = useState("");
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const meta = NEW_DOC_TYPES.find((t) => t.kind === kind)!;

  const createAt = async (targetPath: string, useTemplate: string) => {
    setBusy(true); setError("");
    try {
      const res = await ipcV040.documentCreate(kind, useTemplate, targetPath);
      await openPath(res.path);
      const tabId = getWorkspace().activeTabId;
      if (tabId) enterNewDocEditing(tabId);
      onClose();
    } catch (e) {
      const d = describeNewDocError(e);
      if (d.reason === "unknownTemplate") {
        setTemplateId("blank");
        setError("模板不可用，已切回空白模板");
      } else if (d.message === "已有同名文件") {
        setExists(true); setError("已有同名文件");
      } else {
        setError(d.message);
      }
    } finally { setBusy(false); }
  };

  const chooseAndCreate = async () => {
    if (!isTauri) { setError("浏览器预览模式不会创建文件"); return; }
    const target = await pickSavePath(defaultFileName(kind), filtersForKind(kind));
    if (!target) return;
    setExists(false);
    await createAt(target, templateId);
  };

  const autoNumber = async () => {
    if (!isTauri || !exists) return;
    const target = await pickSavePath(defaultFileName(kind), filtersForKind(kind));
    if (!target) return;
    for (let n = 2; n <= 99; n++) {
      try {
        const res = await ipcV040.documentCreate(kind, templateId === "unknown" ? "blank" : templateId, numberedPath(target, n));
        setExists(false); setError("");
        await openPath(res.path);
        const tabId = getWorkspace().activeTabId;
        if (tabId) enterNewDocEditing(tabId);
        onClose();
        return;
      } catch (e) {
        if ((e as { code?: string })?.code !== "TARGET_EXISTS") { setError(describeNewDocError(e).message); return; }
      }
    }
    setError("同名文件过多，请改名");
  };

  return (
    <div className="wb-dialog-overlay" role="dialog" aria-label="新建文档">
      <div className="wb-dialog m3-new-doc-dialog">
        <h3>新建文档</h3>
        <div className="m3-new-types" role="radiogroup" aria-label="文档类型">
          {NEW_DOC_TYPES.map((t) => (
            <button key={t.kind} type="button" role="radio" aria-checked={kind === t.kind} className={kind === t.kind ? "is-active" : ""} onClick={() => { setKind(t.kind); setTemplateId("blank"); setExists(false); setError(""); }}>{t.label}</button>
          ))}
        </div>
        <label>模板<select value={templateId} disabled={meta.templates.length <= 1} onChange={(e) => setTemplateId(e.target.value)}>
          {meta.templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select></label>
        {error ? <div className="m3-link-error" role="alert">{error}</div> : null}
        {exists ? (
          <div className="m3-new-exists">
            <button type="button" disabled={busy} onClick={() => { setExists(false); void chooseAndCreate(); }}>改名</button>
            <button type="button" disabled={busy} onClick={() => void autoNumber()}>自动加序号</button>
          </div>
        ) : null}
        <div className="wb-dialog-buttons">
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" className="m3-btn-primary" disabled={busy} onClick={() => void chooseAndCreate()}>{busy ? "创建中…" : "选择位置并创建"}</button>
        </div>
      </div>
    </div>
  );
}
