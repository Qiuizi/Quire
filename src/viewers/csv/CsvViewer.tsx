import { useCallback, useEffect, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM3 } from "../../services/ipcM3";
import type { CsvOpenOptions, CsvPatch, CsvSession } from "../../services/contractM3";
import { applyLocalCsvPatches, csvReadOnlyLabel, getCsvEdit, resetCsvEdit, setCsvEdit, useCsvEdit } from "../../stores/csvEditStore";
import { toast } from "../../stores/notificationStore";
import { isTauri } from "../../services/env";
import { getFocusedTabId } from "../../stores/splitStore";

const WINDOW_ROWS = 100;

/** M3-C CSV windowed grid: delimiter/encoding switch, cell editing, leading-zero strings, large-file lock. */
export default function CsvViewer() {
  const adapter = useCurrentAdapter();
  const state = useCsvEdit();
  const [opts, setOpts] = useState<CsvOpenOptions>({});
  const [colCount, setColCount] = useState(0);
  const optsRef = useRef<CsvOpenOptions>({});
  const editCellRef = useRef<(row: number, col: number, value: string | null) => Promise<void>>(async () => undefined);
  useEffect(() => { optsRef.current = opts; }, [opts]);

  const open = useCallback(async (nextOpts: CsvOpenOptions) => {
    if (!isTauri) {
      setCsvEdit({ session: null, rows: [["00123", "示例"]] });
      return;
    }
    try {
      const session: CsvSession = await ipcM3.csvOpen(adapter.handle.docId, adapter.handle.rev, nextOpts);
      const win = await ipcM3.csvReadWindow(session.sessionId, 0, Math.min(WINDOW_ROWS, session.rowCount), 0, session.columnCount);
      setColCount(session.columnCount);
      setCsvEdit({ session, rows: win.rows, rowStart: win.rowStart, patches: [], dirty: false, editing: null, saveState: "idle" });
    } catch (e) {
      toast((e as { code?: string })?.code === "ENCODING_ERROR" ? "编码无法解析，请切换编码重试" : "CSV 打开失败");
    }
  }, [adapter]);

  useEffect(() => {
    void open({});
    return () => {
      const s = getCsvEdit().session;
      if (s && isTauri) void ipcM3.csvClose(s.sessionId).catch(() => undefined);
      resetCsvEdit();
    };
  }, [open]);

  const editCell = async (row: number, col: number, value: string | null) => {
    const s = state.session;
    if (!s || !s.editable) return;
    const patch: CsvPatch = value === null ? { row, col, clear: true } : { row, col, value };
    if (isTauri) {
      try {
        await ipcM3.csvApplyPatches(s.sessionId, [patch]);
      } catch {
        toast("单元格修改未应用，原文件未动");
        return;
      }
    }
    const patches = [...state.patches, patch];
    setCsvEdit({ patches, dirty: true, editing: null, rows: applyLocalCsvPatches(state.rows, state.rowStart, patches, colCount) });
  };
  editCellRef.current = editCell;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      if (adapter.kind !== "csv") return;
      if (e.defaultPrevented) return;
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("quire:csv-save-as", { detail: { tabId: adapter.handle.tabId } }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [adapter]);

  useEffect(() => {
    const onCmd = (ev: Event) => {
      const d = (ev as CustomEvent<{ cmd: string; delimiter?: string; encoding?: string }>).detail;
      if (!d || adapter.kind !== "csv") return;
      if (d.cmd === "reopen") {
        const next = { ...optsRef.current, ...(d.delimiter ? { delimiter: d.delimiter } : {}), ...(d.encoding ? { encoding: d.encoding } : {}) };
        optsRef.current = next;
        setOpts(next);
        void open(next);
      } else if (d.cmd === "reload") {
        void open(optsRef.current);
      } else if (d.cmd === "commit-cell") {
        const cur = getCsvEdit().editing;
        if (cur) void editCellRef.current(cur.row, cur.col, cur.value);
      }
    };
    window.addEventListener("quire:csv-command", onCmd);
    return () => window.removeEventListener("quire:csv-command", onCmd);
  }, [adapter.kind, open]);

  const header = state.session?.hasHeader && state.rows.length > 0 ? state.rows[0] : null;
  const body = header ? state.rows.slice(1) : state.rows;
  void csvReadOnlyLabel(state.session);
  return (
    <div className="m3-csv-viewer" data-editable={state.session?.editable ? "true" : "false"}>
      <div className="m3-csv-grid-wrap">
        <table className="m3-csv-grid">
          {header ? <thead><tr>{header.map((h, c) => <th key={c}>{h}</th>)}</tr></thead> : null}
          <tbody>
            {body.map((row, i) => {
              const actualRow = header ? i + 1 : i;
              return (
                <tr key={actualRow}>
                  {Array.from({ length: Math.max(colCount, row.length) }, (_, col) => {
                    const value = row[col] ?? "";
                    const editing = state.editing?.row === actualRow && state.editing?.col === col;
                    return (
                      <td key={col} data-col={col} onDoubleClick={() => state.session?.editable && setCsvEdit({ editing: { row: actualRow, col, value } })}>
                        {editing ? (
                          <input
                            autoFocus
                            className="m3-csv-cell-input"
                            value={state.editing!.value}
                            onChange={(e) => setCsvEdit({ editing: { row: actualRow, col, value: e.target.value } })}
                            onBlur={(e) => void editCell(actualRow, col, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); setCsvEdit({ editing: { row: actualRow, col, value: (e.target as HTMLInputElement).value } }); void editCell(actualRow, col, (e.target as HTMLInputElement).value); }
                              else if (e.key === "Escape") setCsvEdit({ editing: null });
                            }}
                          />
                        ) : value}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
