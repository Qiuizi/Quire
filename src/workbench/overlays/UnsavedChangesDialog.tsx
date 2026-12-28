import { useEffect, useRef } from "react";
import {
  discardGuardedPending,
  resolveCloseGuard,
  saveGuardedPending,
  useEditGlobal,
} from "../../stores/editStore";

/** 关闭脏标签 / 窗口 / 页面管理三选一：主操作 / 放弃更改 / 取消，默认焦点在主操作。 */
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

  const saveLabel = p.kind === "xlsx" ? "另存为新表格" : p.kind === "pdfPageOps" ? "另存为新 PDF" : "保存";
  const desc =
    p.kind === "xlsx"
      ? "「另存为新表格」会打开系统保存对话框，原文件保持不变；如果不保存，未写回的单元格修改将丢失。"
      : p.kind === "pdfPageOps"
        ? "「另存为新 PDF」会保留页面调整结果，原文件保持不变；如果不保存，当前页面操作清单将丢失。"
        : "如果不保存，你的修改仍会在本地草稿区保留一段时间；原文件不会被写入。";

  const finish = (choice: "save" | "discard" | "cancel") => {
    if (choice === "cancel") {
      resolveCloseGuard("cancel");
      return;
    }
    if (choice === "discard") {
      discardGuardedPending(p);
      resolveCloseGuard("discard");
      return;
    }
    void (async () => {
      const ok = await saveGuardedPending(p);
      // 保存失败或冲突：交给状态 pill / 冲突条提示，并阻止关闭/退出
      resolveCloseGuard(ok ? "discard" : "cancel");
    })();
  };

  return (
    <div className="m2-modal-backdrop" role="presentation">
      <div className="m2-modal glass" role="dialog" aria-modal="true" aria-labelledby="m2-unsaved-title">
        <h2 id="m2-unsaved-title" className="m2-modal-title">要保存对「{p.tabName}」的更改吗？</h2>
        <p className="m2-modal-desc">{desc}</p>
        <div className="m2-modal-actions">
          <button type="button" className="m2-btn" onClick={() => finish("cancel")}>取消</button>
          <button type="button" className="m2-btn danger" onClick={() => finish("discard")}>放弃更改</button>
          <button ref={saveRef} type="button" className="m2-btn primary" onClick={() => finish("save")}>{saveLabel}</button>
        </div>
      </div>
    </div>
  );
}