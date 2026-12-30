/** Runtime row hiding for @silurus/ooxml's worksheet projection (rowHeights is 1-based; 0 = hidden). */

export interface HiddenRowsWorksheet {
  rowHeights?: Record<number, number>;
}

export interface HiddenRowsEngine {
  currentWorksheet?: HiddenRowsWorksheet | null;
  afterOutlineMutation?: (ws: unknown) => void;
}

const ORIGINAL_HEIGHTS = new WeakMap<object, Map<number, number | undefined>>();

export function syncHiddenRowsInEngine(engine: HiddenRowsEngine | null | undefined, hiddenRows: number[]): boolean {
  const ws = engine?.currentWorksheet;
  if (!ws || !ws.rowHeights) return false;
  let saved = ORIGINAL_HEIGHTS.get(ws);
  if (!saved) {
    saved = new Map<number, number | undefined>();
    ORIGINAL_HEIGHTS.set(ws, saved);
  }
  const wanted = new Set<number>();
  for (const row of hiddenRows) {
    if (Number.isInteger(row) && row > 0) wanted.add(row);
  }
  let changed = false;
  for (const [row, original] of [...saved.entries()]) {
    if (wanted.has(row)) continue;
    if (original === undefined) delete ws.rowHeights[row];
    else ws.rowHeights[row] = original;
    saved.delete(row);
    changed = true;
  }
  for (const row of wanted) {
    if (!saved.has(row)) {
      const cur = ws.rowHeights[row];
      saved.set(row, typeof cur === "number" ? cur : undefined);
      ws.rowHeights[row] = 0;
      changed = true;
    } else if (ws.rowHeights[row] !== 0) {
      ws.rowHeights[row] = 0;
      changed = true;
    }
  }
  if (changed) engine?.afterOutlineMutation?.(ws);
  return changed;
}

export function syncViewerHiddenRows(viewer: unknown, hiddenRows: number[]): boolean {
  const v = viewer as (HiddenRowsEngine & { engine?: HiddenRowsEngine }) | null | undefined;
  if (!v) return false;
  // @silurus/ooxml 的 XlsxViewer 对外暴露的就是 engine 本身（含 currentWorksheet/afterOutlineMutation）；
  // 兼容传入外层包装对象（带 .engine）的情况。
  const engine = v.currentWorksheet ? v : v.engine;
  return syncHiddenRowsInEngine(engine, hiddenRows);
}
