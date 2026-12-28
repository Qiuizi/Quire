import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { setDrawerSegment, setLeftOpen, toggleLeft, useLayout } from "../../stores/layoutStore";
import { ToolbarBtn, ToolbarSep } from "./ToolbarBits";
import ModeSwitch from "./ModeSwitch";
import {
  cellInputText,
  getXlsxState,
  saveXlsxAs,
  useXlsxModel,
  xlsxCancelEdit,
  xlsxCommitEdit,
  xlsxRedo,
  xlsxStartBarEdit,
  xlsxUndo,
  xlsxUpdateDraft,
} from "../../viewers/office/xlsxEditModel";

const FORMAT_TITLE = "M2 仅开放值与公式修改，数字格式与对齐胶囊暂置灰";

function savePillText(m: ReturnType<typeof useXlsxModel>): string {
  if (m.readOnly) return "只读锁定";
  if (m.saving) return "保存中…";
  if (m.saveState === "conflict") return "有冲突";
  if (m.saveState === "error") return "保存失败";
  if (m.dirty) return "未保存 · Ctrl+S 另存为";
  if (m.saveState === "saved") return "已保存";
  return "已保存";
}

/** M2 XLSX edit Row 2: Apple Numbers-style single-line value/formula bar (≤ 18 controls). */
export default function XlsxEditToolbar({
  tabId,
  adapter,
  onOpenSettings,
}: {
  tabId: string;
  adapter: AdapterRuntime;
  onOpenSettings: () => void;
}) {
  const m = useXlsxModel(tabId);
  const layout = useLayout();
  const [narrow, setNarrow] = useState(false);
  const [veryNarrow, setVeryNarrow] = useState(false);

  useEffect(() => {
    const onResize = () => {
      setNarrow(window.innerWidth < 1420);
      setVeryNarrow(window.innerWidth < 1180);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const sheetName = m.session?.sheets[m.activeSheet]?.name ?? "工作表";
  const barValue = m.editingCell ? m.draft : cellInputText(m.cell);
  const locked = m.readOnly || !m.session || m.loading;
  const alignValue = (m.cell?.style?.horizontalAlign as string | null | undefined) ?? "left";
  const numFmt = m.cell?.style?.numberFormat ?? "常规";
  const pill = savePillText(m);

  const onBarKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void (async () => {
        await xlsxCommitEdit(tabId);
        await saveXlsxAs(tabId, adapter);
      })();
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); void xlsxCommitEdit(tabId, e.shiftKey ? "up" : "down"); }
    else if (e.key === "Tab") { e.preventDefault(); void xlsxCommitEdit(tabId, e.shiftKey ? "left" : "right"); }
    else if (e.key === "Escape") { e.preventDefault(); xlsxCancelEdit(tabId); }
  };

  return (
    <>
      <ToolbarBtn active={layout.leftOpen} title={layout.leftOpen ? "收起左侧抽屉" : "展开工作表列表"} onClick={toggleLeft}>
        ☰
      </ToolbarBtn>
      <button
        type="button"
        className="wb-tb-title xlsx-sheet-btn"
        title="展开左侧工作表列表"
        onClick={() => { setLeftOpen(true); setDrawerSegment("outline"); }}
      >
        {sheetName}
      </button>
      <ToolbarSep />
      <span className="xlsx-addr-badge" title="当前单元格地址">{m.activeCell}</span>
      <span className="xlsx-fx-label" aria-hidden="true">fx</span>
      <input
        className="xlsx-fx-input"
        type="text"
        value={barValue}
        disabled={locked}
        spellCheck={false}
        placeholder={m.readOnly ? "只读锁定" : "输入值或 =公式"}
        aria-label="公式或值输入条"
        title={m.readOnlyReason ?? (m.readOnly ? "只读锁定" : "编辑单元格值或公式（以 = 开头）")}
        onFocus={() => { if (!locked && !m.editingCell) xlsxStartBarEdit(tabId); }}
        onChange={(e) => {
          if (locked) return;
          if (!m.editingCell) xlsxStartBarEdit(tabId);
          xlsxUpdateDraft(tabId, e.target.value);
        }}
        onKeyDown={onBarKey}
      />
      {!narrow ? (
        <div className="m2-seg xlsx-align-seg" role="group" aria-label="水平对齐（暂不可用）" title={FORMAT_TITLE}>
          {(["left", "center", "right"] as const).map((a) => (
            <button
              key={a}
              type="button"
              className={`m2-seg-btn${alignValue === a ? " active" : ""}`}
              disabled
              aria-pressed={alignValue === a}
              title={FORMAT_TITLE}
            >
              {a === "left" ? "左" : a === "center" ? "中" : "右"}
            </button>
          ))}
        </div>
      ) : (
        <select className="m2-edit-select xlsx-fmt-select" disabled title={FORMAT_TITLE} aria-label="对齐">
          <option>对齐 ▾</option>
        </select>
      )}
      <select className="m2-edit-select xlsx-fmt-select" disabled title={FORMAT_TITLE} aria-label="数字格式" value="general" onChange={() => undefined}>
        <option value="general">{numFmt === "常规" ? "数字格式 ▾" : `${numFmt}`}</option>
      </select>
      {!veryNarrow ? (
        <span className="xlsx-edit-history">
          <ToolbarBtn title="撤销 (Ctrl+Z)" disabled={locked || !m.undo.length} onClick={() => void xlsxUndo(tabId)}>
            ↶
          </ToolbarBtn>
          <ToolbarBtn title="重做 (Ctrl+Y)" disabled={locked || !m.redo.length} onClick={() => void xlsxRedo(tabId)}>
            ↷
          </ToolbarBtn>
        </span>
      ) : null}
      <div className="wb-tb-spacer" />
      <button
        type="button"
        className={`m2-save-pill state-${m.readOnly ? "readonly" : m.saveState}`}
        title={m.error ?? (m.dirty ? "另存为新表格 (Ctrl+S，不覆盖原文件)" : "已与磁盘同步；Ctrl+S 打开另存为新表格")}
        disabled={m.saving || m.readOnly || !m.session}
        onClick={() => { if (m.dirty || m.saveState === "error") void (async () => { if (getXlsxState(tabId).editingCell) await xlsxCommitEdit(tabId); await saveXlsxAs(tabId, adapter); })(); }}
      >
        {pill}
      </button>
      <ModeSwitch tabId={tabId} adapter={adapter} />
      <button type="button" className="wb-tb-btn" title="设置" onClick={onOpenSettings} aria-label="设置">⚙</button>
    </>
  );
}