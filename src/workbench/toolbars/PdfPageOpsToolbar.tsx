import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AdapterRuntime } from "../../viewers/adapter";
import { baseFileName } from "../../services/exportNaming";
import { toast } from "../../stores/notificationStore";
import { ToolbarBtn, ToolbarSep } from "./ToolbarBits";
import {
  deleteSelectedPages,
  exportSelectedPages,
  mergePdfFiles,
  pageOpsModified,
  parsePageRangeKeys,
  redoPageOps,
  requestExitPageOps,
  rotatePages,
  savePageOpsAs,
  setThumbSize,
  undoPageOps,
  usePageOps,
} from "../../viewers/pdf/pageops/pageOpsModel";

export default function PdfPageOpsToolbar({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const s = usePageOps(tabId);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [rangeText, setRangeText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedCount = s.selected.length;

  useEffect(() => {
    if (!rangeOpen) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setRangeOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rangeOpen]);

  const submitRange = async () => {
    const keys = parsePageRangeKeys(s.entries, rangeText.trim());
    if (!keys.length) { toast("请输入有效的页码范围，例如 1-3, 8"); return; }
    setRangeOpen(false);
    await exportSelectedPages(tabId, adapter, keys);
  };

  const onSplit = () => {
    if (s.selected.length > 0) void exportSelectedPages(tabId, adapter, s.selected);
    else { setRangeText(""); setRangeOpen(true); }
  };

  const modified = pageOpsModified(tabId);
  const fileName = baseFileName(adapter.handle.path);
  const targetCount = selectedCount || (s.focusKey ? 1 : 0);
  const deleteDisabled = targetCount === 0 || targetCount >= s.entries.length;

  return (
    <>
      <ToolbarBtn title="返回阅读（Esc）" onClick={() => void requestExitPageOps(tabId, fileName)}>
        ‹ 返回阅读
      </ToolbarBtn>
      <ToolbarSep />
      <span className="wb-tb-zoom pageops-selected-info" title="当前页面选择数量">
        {selectedCount > 0 ? `已选 ${selectedCount} 页` : `共 ${s.entries.length} 页`}
      </span>
      <ToolbarSep />
      <ToolbarBtn title="逆时针旋转 90°" disabled={!targetCount} onClick={() => rotatePages(tabId, 270)}>
        逆时针旋转
      </ToolbarBtn>
      <ToolbarBtn title="顺时针旋转 90°" disabled={!targetCount} onClick={() => rotatePages(tabId, 90)}>
        顺时针旋转
      </ToolbarBtn>
      <ToolbarBtn
        title={deleteDisabled ? (targetCount === 0 ? "请先选择要删除的页面" : "至少保留一页") : "删除选中页 (Delete)"}
        disabled={deleteDisabled}
        onClick={() => deleteSelectedPages(tabId)}
      >
        删除
      </ToolbarBtn>
      <ToolbarBtn title="合并外部 PDF（插入到选中页之后）" onClick={() => void mergePdfFiles(tabId)}>
        合并 PDF…
      </ToolbarBtn>
      <ToolbarBtn
        title={selectedCount ? `拆分导出选中的 ${selectedCount} 页` : "按范围拆分导出，如 1-3, 8"}
        onClick={onSplit}
      >
        拆分导出…
      </ToolbarBtn>
      <div className="wb-tb-spacer" />
      <label className="pageops-size" title="缩略图大小（120–240px）">
        <input
          type="range"
          min={120}
          max={240}
          step={4}
          value={s.thumbSize}
          aria-label="缩略图大小"
          onChange={(e) => setThumbSize(tabId, Number(e.target.value))}
        />
      </label>
      <ToolbarBtn title="撤销 (Ctrl+Z)" disabled={s.index <= 0} onClick={() => undoPageOps(tabId)}>
        撤销
      </ToolbarBtn>
      <ToolbarBtn title="重做 (Ctrl+Y)" disabled={s.index >= s.history.length - 1} onClick={() => redoPageOps(tabId)}>
        重做
      </ToolbarBtn>
      <button
        type="button"
        className={`m2-save-pill${modified ? " state-dirty" : ""}${s.saveError ? " state-error" : ""}`}
        title={modified ? "另存为新 PDF（原文件保持不变）" : "页面操作已应用 / 未修改"}
        disabled={s.saving}
        onClick={() => { if (modified) void savePageOpsAs(tabId, adapter); }}
      >
        {s.saving ? "保存中…" : s.saveError ? "保存失败" : modified ? `未保存 · ${s.index} 处` : "已同步"}
      </button>

      {rangeOpen ? createPortal(
        <div className="m2-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setRangeOpen(false); }}>
          <div className="m2-modal glass" role="dialog" aria-modal="true" aria-labelledby="pageops-range-title">
            <h2 id="pageops-range-title" className="m2-modal-title">拆分导出页面</h2>
            <p className="m2-modal-desc">输入当前页面序号，例如「1-3, 8」，将选中页导出为新 PDF，原文件不变。</p>
            <input
              ref={inputRef}
              className="m2-input"
              type="text"
              value={rangeText}
              placeholder="如 1-3, 8"
              onChange={(e) => setRangeText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void submitRange(); }
              }}
            />
            <div className="m2-modal-actions">
              <button type="button" className="m2-btn" onClick={() => setRangeOpen(false)}>取消</button>
              <button type="button" className="m2-btn primary" onClick={() => void submitRange()}>导出</button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}