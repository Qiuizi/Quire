import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { ToolbarBtn } from "./ToolbarBits";
import ModeSwitch from "./ModeSwitch";
import XlsxRecalcPill from "./XlsxRecalcPill";
import { currentArgIndex, formulaFunctionPrefix, splitSignatures, suggestFunction, suggestFunctions, toggleRefAtCaret, XLSX_FUNCTION_DESC_ZH } from "../../viewers/office/xlsxFormulaDict";
import { getRecalcState, loadFunctionCatalog } from "../../viewers/office/xlsxRecalcStore";
import { useRef } from "react";
import {
  cellInputText,
  getXlsxState,
  saveXlsxAs,
  useXlsxModel,
  xlsxCancelEdit,
  xlsxCommitEdit,
  xlsxMoveFormulaRef,
  xlsxRedo,
  xlsxSetFormulaCaret,
  xlsxStartBarEdit,
  xlsxUndo,
  xlsxUpdateDraft,
} from "../../viewers/office/xlsxEditModel";
import type { ArrowKey } from "../../viewers/office/xlsxFormulaRefs";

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
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const m = useXlsxModel(tabId);
  const [narrow, setNarrow] = useState(false);
  const [veryNarrow, setVeryNarrow] = useState(false);
  const [sugIdx, setSugIdx] = useState(0);
  const [sugDismissed, setSugDismissed] = useState(false);
  const barRef = useRef<HTMLInputElement>(null);
  const [caretTick, setCaretTick] = useState(0);

  useEffect(() => {
    const onResize = () => {
      setNarrow(window.innerWidth < 1420);
      setVeryNarrow(window.innerWidth < 1180);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const barValue = m.editingCell ? m.draft : cellInputText(m.cell);
  const locked = m.readOnly || !m.session || m.loading;
  const alignValue = (m.cell?.style?.horizontalAlign as string | null | undefined) ?? "left";
  const numFmt = m.cell?.style?.numberFormat ?? "常规";
  const pill = savePillText(m);

  const formulaMode = barValue.startsWith("=") && m.editingCell;
  const prefix = formulaMode ? formulaFunctionPrefix(barValue) : null;
  const catalog = getRecalcState(tabId).catalog;
  const suggestions = formulaMode && prefix && !sugDismissed ? suggestFunctions(prefix, catalog, 6) : [];
  const fname = formulaMode ? (barValue.match(/([A-Za-z][A-Za-z0-9_.]*)\(/) || [])[1] : null;
  const sig = fname ? catalog.find((c) => c.name.toUpperCase() === fname.toUpperCase())?.signature ?? "" : "";
  const argIdx = sig ? currentArgIndex(barValue) : 0;
  const typo = formulaMode && prefix ? suggestFunction(prefix, catalog) : null;
  useEffect(() => { if (m.editingCell) void loadFunctionCatalog(tabId); }, [m.editingCell, tabId]);
  const acceptSuggestion = (name: string) => {
    const before = barValue.slice(0, barValue.length - (prefix?.length ?? 0));
    const next = `${before}${name}(`;
    xlsxUpdateDraft(tabId, next, next.length); setSugIdx(0); setSugDismissed(false);
    requestAnimationFrame(() => { const el = barRef.current; if (el) { el.focus(); el.setSelectionRange(next.length, next.length); } });
  };
  useEffect(() => {
    if (m.editFocus !== "bar" || !m.editingCell) return;
    const el = barRef.current;
    if (!el) return;
    const pos = Math.max(0, Math.min(m.formulaCaret, el.value.length));
    try { if (el.selectionStart !== pos || el.selectionEnd !== pos) el.setSelectionRange(pos, pos); } catch { /* ignore */ }
  }, [m.draft, m.formulaCaret, m.editFocus, m.editingCell]);
  const onBarKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "F4") { e.preventDefault(); const el = e.currentTarget; const pos = el.selectionStart ?? barValue.length; const r = toggleRefAtCaret(barValue, pos); xlsxUpdateDraft(tabId, r.input, r.caret); requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret)); return; }
    if (formulaMode && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const before = e.currentTarget.selectionStart ?? barValue.length;
      xlsxSetFormulaCaret(tabId, before);
      if (xlsxMoveFormulaRef(tabId, e.key as ArrowKey)) { e.preventDefault(); return; }
    }
    if (formulaMode && suggestions.length && !e.ctrlKey && !e.metaKey) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSugIdx((i) => (i + 1) % suggestions.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSugIdx((i) => (i - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === "Tab" || e.key === "Enter") { e.preventDefault(); acceptSuggestion(suggestions[Math.min(sugIdx, suggestions.length - 1)].name); return; }
      if (e.key === "Escape") { e.preventDefault(); setSugDismissed(true); return; }
    }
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
          xlsxUpdateDraft(tabId, e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        ref={barRef}
        onKeyUp={(e) => { setCaretTick((v) => v + 1); if (m.editingCell) xlsxSetFormulaCaret(tabId, e.currentTarget.selectionStart ?? 0); }}
        onSelect={(e) => { setCaretTick((v) => v + 1); if (m.editingCell) xlsxSetFormulaCaret(tabId, e.currentTarget.selectionStart ?? 0); }}
        onKeyDown={onBarKey}
      />
      <XlsxRecalcPill tabId={tabId} adapter={adapter} />
      {formulaMode && suggestions.length ? (
        <div className="xlsx-formula-suggest" role="listbox" style={{ position: "absolute", top: 34, left: 120, zIndex: 50, background: "var(--surface-raised, #fff)", border: "1px solid var(--border, #ccd2dd)", borderRadius: 8, padding: 4, minWidth: 280 }}>
          {suggestions.map((f, i) => <div key={f.name} role="option" aria-selected={i === sugIdx} className={i === sugIdx ? "is-active" : ""} onMouseDown={(e) => { e.preventDefault(); acceptSuggestion(f.name); }}><strong>{f.name}</strong> <span>{XLSX_FUNCTION_DESC_ZH[f.name.toUpperCase()] ?? f.name}</span>{!f.supported ? <small style={{ opacity: .6 }}> 暂不支持</small> : null}</div>)}
        </div>
      ) : null}
      {formulaMode && sig ? <div className="xlsx-formula-hint">{splitSignatures(sig).map((part, i) => <span key={i} style={{ fontWeight: i === argIdx ? 700 : 400 }}>{i > 0 ? ", " : ""}{part}</span>)}</div> : null}
      {typo ? <div className="xlsx-formula-typo" role="status">{typo}</div> : null}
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
    </>
  );
}
