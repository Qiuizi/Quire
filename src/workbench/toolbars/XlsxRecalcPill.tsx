import { useEffect, useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { useXlsxModel } from "../../viewers/office/xlsxEditModel";
import { cancelRecalc, ensureRecalcSession, loadRecalcErrors, loadFunctionCatalog, recalcXlsx, useRecalcState } from "../../viewers/office/xlsxRecalcStore";
import { errorReasonZh, pillText, pillTone } from "../../viewers/office/xlsxFormulaDict";
import { isTauri } from "../../services/env";
import { getFocusedTabId, getSplit } from "../../stores/splitStore";

export default function XlsxRecalcPill({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const edit = useXlsxModel(tabId);
  const rec = useRecalcState(tabId);
  const [openErrors, setOpenErrors] = useState(false);
  const [openMenu, setOpenMenu] = useState(false);
  const sessionId = edit.session?.sessionId ?? rec.sessionId;
  useEffect(() => { if (isTauri) void ensureRecalcSession(tabId, adapter.handle.docId, adapter.handle.rev); }, [tabId, adapter.handle.docId, adapter.handle.rev]);
  useEffect(() => { void loadFunctionCatalog(tabId); }, [tabId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F9") {
        const focused = getFocusedTabId() ?? getSplit().splitTabId;
        if (focused && focused !== adapter.handle.tabId) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        doRecalc();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabId, sessionId, edit.editing, adapter.handle.tabId]);
  const status = rec?.summary?.status ?? "notNeeded";
  const text = pillText(status, rec?.summary?.errorCount ?? 0, rec?.summary?.unsupportedCount ?? 0, rec?.formulaCount ?? 0);
  if (!rec || !text) return null;
  const tone = pillTone(status, rec.summary?.errorCount ?? 0);
  const running = status === "running" || status === "stale";
  const doRecalc = () => { if (sessionId) void recalcXlsx(tabId, sessionId); else void ensureRecalcSession(tabId, adapter.handle.docId, adapter.handle.rev); };
  return (
    <span className={`xlsx-recalc-wrap xlsx-pill-tone-${tone}`} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
      <button type="button" className={`xlsx-recalc-pill tone-${tone}`} data-status={status} aria-label="重算状态" onClick={() => {
        if (status === "done" && (rec.summary?.errorCount ?? 0) > 0) { setOpenErrors(true); void loadRecalcErrors(tabId); }
        else if (status === "timeout" || status === "skippedLimit" || status === "idle" || status === "cancelled") doRecalc();
        else if (status === "done") setOpenMenu((v) => !v);
      }}>
        {running ? <span className="xlsx-recalc-spinner" aria-hidden="true" /> : null}{text}
      </button>
      {running ? <button type="button" className="xlsx-recalc-cancel" onClick={() => void cancelRecalc(tabId)}>取消</button> : null}
      {openMenu ? (
        <div className="wb-more-menu" role="menu" style={{ position: "absolute", top: "100%", right: 0, zIndex: 30 }}>
          <button type="button" role="menuitem" onClick={() => { setOpenMenu(false); doRecalc(); }}>重新计算公式 F9</button>
        </div>
      ) : null}
      {openErrors ? (
        <div className="wb-dialog-overlay" role="dialog" aria-label="公式错误列表">
          <div className="wb-dialog xlsx-error-list">
            <h3>公式错误</h3>
            <p>存在 {rec.summary?.circularCount ?? 0} 处循环引用</p>
            {rec.errors.map((it) => (
              <button key={`${it.sheetIndex}:${it.address}`} type="button" className="xlsx-error-item" onClick={() => { window.dispatchEvent(new CustomEvent("quire:xlsx-jump", { detail: { sheetIndex: it.sheetIndex, address: it.address } })); setOpenErrors(false); }}>
                {it.sheetName} · {it.address} · {it.error ?? it.functionName ?? ""} · {it.kind === "unsupported" ? "暂不支持的函数" : errorReasonZh(it.error)}
              </button>
            ))}
            <p>共 {rec.errorTotal} 个错误单元格，已显示 {rec.errors.length} 个 · 循环引用 {rec.summary?.circularCount ?? 0} 处</p>
            {rec.errorTotal > rec.errors.length ? (
              <button type="button" onClick={() => void loadRecalcErrors(tabId, rec.errors.length)}>加载更多</button>
            ) : null}
            <p>另有 {rec.summary?.unsupportedCount ?? 0} 个未支持的函数</p>
            <button type="button" onClick={() => setOpenErrors(false)}>关闭</button>
          </div>
        </div>
      ) : null}
    </span>
  );
}
