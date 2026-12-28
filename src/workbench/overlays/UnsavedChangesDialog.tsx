import { useEffect, useRef } from "react";
import {
  discardChanges, resolveCloseGuard, saveTab, useEditGlobal,
} from "../../stores/editStore";
import { cleanupEditTab } from "../../stores/editStore";
import { closeTabForce } from "../../stores/workspaceStore";

/** 关闭脏标签三选一：保存 / 放弃更改 / 取消，默认焦点在「保存」。 */
export default function UnsavedChangesDialog() {
  const g = useEditGlobal();
  const p = g.pendingClose;
  const saveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!p) return;
    saveRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        resolveCloseGuard("cancel");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);

  if (!p) return null;

  const finish = (choice: "save" | "discard" | "cancel") => {
    if (choice === "save") {
      void (async () => {
        const ok = await saveTab(p.tabId, "normal");
        if (ok) {
          resolveCloseGuard("cancel");
          await cleanupEditTab(p.tabId);
          await closeTabForce(p.tabId);
        } else {
          // 保存失败或冲突：保持对话框关闭并回到编辑态，由状态 pill / 冲突条提示
          resolveCloseGuard("cancel");
        }
      })();
      return;
    }
    if (choice === "discard") {
      discardChanges(p.tabId);
      resolveCloseGuard("cancel");
      void cleanupEditTab(p.tabId).then(() => closeTabForce(p.tabId));
      return;
    }
    resolveCloseGuard("cancel");
  };

  return (
    <div className="m2-modal-backdrop" role="presentation">
      <div className="m2-modal glass" role="dialog" aria-modal="true" aria-labelledby="m2-unsaved-title">
        <h2 id="m2-unsaved-title" className="m2-modal-title">要保存对「{p.tabName}」的更改吗？</h2>
        <p className="m2-modal-desc">如果不保存，你的修改仍会在本地草稿区保留一段时间；原文件不会被写入。</p>
        <div className="m2-modal-actions">
          <button type="button" className="m2-btn" onClick={() => finish("cancel")}>取消</button>
          <button type="button" className="m2-btn danger" onClick={() => finish("discard")}>放弃更改</button>
          <button ref={saveRef} type="button" className="m2-btn primary" onClick={() => finish("save")}>保存</button>
        </div>
      </div>
    </div>
  );
}