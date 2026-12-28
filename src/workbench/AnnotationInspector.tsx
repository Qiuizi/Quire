import { useCallback, useEffect, useMemo, useState } from "react";
import type { AdapterRuntime, Annotation, HighlightColor } from "../viewers/adapter";
import { isTauri } from "../services/env";
import { m2ErrorCode } from "../services/contractM2";
import {
  exportDocAnnotationsMarkdown,
  getDocState,
  loadDocAnnotations,
  markPulse,
  reloadDocAnnotations,
  resolveDocKey,
  restoreDocAnnotation,
  useDocAnnotations,
} from "../stores/annotationStore";
import { dismissDialog, showDialog, toast } from "../stores/notificationStore";
import { pickSavePath } from "../services/system";
import { defaultMarkdownExcerptName, exportDoneMessage } from "../services/exportNaming";
import AnnotationCard from "./AnnotationCard";
import { startExportAnnotatedPdf } from "./pdfExportController";
import { HIGHLIGHT_PALETTE } from "./overlays/selectionFloating";
import {
  getAnnotationFilter,
  groupAnnotations,
  setAnnotationFilter,
  type AnnotationFilter,
  type AnnotationSort,
} from "./annotations/filter";

const PAGE_STEP = 60;

export default function AnnotationInspector({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const [docKey, setDocKey] = useState<string | null>(null);
  const docState = useDocAnnotations(docKey);
  const [previewItems, setPreviewItems] = useState<Annotation[]>([]);
  const [previewTick, setPreviewTick] = useState(0);
  const [filter, setFilter] = useState<AnnotationFilter>(() => getAnnotationFilter(""));
  const [limit, setLimit] = useState(PAGE_STEP);
  const [exporting, setExporting] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  /* Resolve docKey for this document revision. */
  useEffect(() => {
    let cancelled = false;
    setDocKey(null);
    resolveDocKey(adapter.handle.docId, adapter.handle.rev)
      .then((k) => {
        if (cancelled) return;
        setDocKey(k);
        if (isTauri) void loadDocAnnotations(k, adapter.handle.path, adapter.kind);
        else adapter.annotations.list().then((list) => !cancelled && setPreviewItems(list)).catch(() => undefined);
      })
      .catch(() => {
        if (!cancelled) setDocKey(null);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, tabId, previewTick]);

  useEffect(() => {
    if (docKey) setFilter(getAnnotationFilter(docKey));
    setLimit(PAGE_STEP);
  }, [docKey]);

  const items = isTauri ? docState.items : previewItems;
  const updateFilter = useCallback(
    (next: AnnotationFilter) => {
      setFilter(next);
      setLimit(PAGE_STEP);
      if (docKey) setAnnotationFilter(docKey, next);
    },
    [docKey],
  );

  const allGroups = useMemo(
    () => groupAnnotations(items, { filter, docKind: adapter.kind }),
    [items, filter, adapter.kind],
  );
  const filteredCount = allGroups.reduce((n, g) => n + g.items.length, 0);
  const visibleGroups: typeof allGroups = [];
  let remaining = limit;
  for (const g of allGroups) {
    if (remaining <= 0) break;
    const slice = g.items.slice(0, remaining);
    visibleGroups.push({ ...g, items: slice });
    remaining -= slice.length;
  }

  const onLocate = (a: Annotation) => {
    if (adapter.locateAnnotation) adapter.locateAnnotation(a);
    else if (a.page != null) adapter.goToPage(a.page);
    markPulse(a.id);
  };

  const onSaveNote = async (a: Annotation, note: string): Promise<boolean> => {
    try {
      await adapter.annotations.update(a.id, { note: note.trim() });
      if (!isTauri) adapter.annotations.list().then(setPreviewItems).catch(() => undefined);
      return true;
    } catch {
      toast("批注保存失败，请稍后重试");
      return false;
    }
  };

  const onDelete = async (a: Annotation) => {
    try {
      await adapter.annotations.remove(a.id);
      if (!isTauri) {
        adapter.annotations.list().then(setPreviewItems).catch(() => undefined);
        toast("已删除高亮");
        return;
      }
      const key = docKey;
      toast(a.kind === "note" ? "已删除批注" : "已删除高亮", {
        actionLabel: key ? "撤销" : undefined,
        durationMs: 6000,
        onAction: async () => {
          if (!key) return;
          try {
            if (adapter.restoreAnnotation) await adapter.restoreAnnotation(a.id);
            else await restoreDocAnnotation(key, a.id);
          } catch {
            toast("撤销失败");
          }
        },
      });
    } catch {
      toast("删除失败，请稍后重试");
    }
  };

  const retry = () => {
    if (!docKey || !isTauri) return;
    reloadDocAnnotations(docKey);
    void loadDocAnnotations(docKey, adapter.handle.path, adapter.kind);
  };

  const runExport = async (ids: string[] | null, filtered: boolean, overwrite: boolean) => {
    if (!docKey || !isTauri) {
      toast("当前模式暂不支持导出");
      return;
    }
    const target = await pickSavePath(defaultMarkdownExcerptName(adapter.handle.path), [
      { name: "Markdown", extensions: ["md"] },
    ]);
    if (!target) return;
    setExporting(true);
    try {
      const res = await exportDocAnnotationsMarkdown(docKey, ids, target, filtered, overwrite);
      toast(exportDoneMessage("已导出 Markdown 摘录", target, `${res.annotationCount} 条批注`));
    } catch (e) {
      if (m2ErrorCode(e) === "TARGET_EXISTS") {
        const dlg = showDialog({
          title: "目标文件已存在",
          description: "继续导出将覆盖该 Markdown 文件，是否覆盖？",
          buttons: [
            { label: "取消", onClick: () => dismissDialog(dlg) },
            {
              label: "覆盖",
              primary: true,
              onClick: () => {
                dismissDialog(dlg);
                void runExport(ids, filtered, true);
              },
            },
          ],
        });
      } else {
        toast("导出失败，请检查目标位置后重试");
      }
    } finally {
      setExporting(false);
    }
  };

  const onExport = () => {
    const isFiltered = filter.colors.length > 0 || filter.onlyNotes;
    const ids = isFiltered ? allGroups.flatMap((g) => g.items.map((a) => a.id)) : null;
    void runExport(ids, isFiltered, false);
  };

  if (isTauri && docKey && docState.status === "error") {
    return (
      <div className="insp-body ann-insp ann-insp-error" role="alert">
        <p className="ann-insp-error-title">批注暂时无法读取</p>
        <p className="ann-insp-error-sub">{docState.errorCode || "DB_ERROR"} · 阅读不受影响，可稍后重试</p>
        <button type="button" className="ann-insp-retry" onClick={retry}>
          重试
        </button>
      </div>
    );
  }

  const loading = isTauri && (!docKey || docState.status === "loading" || docState.status === "idle");
  const toggleColor = (c: HighlightColor) => {
    const has = filter.colors.includes(c);
    const colors = has ? filter.colors.filter((x) => x !== c) : [...filter.colors, c];
    updateFilter({ ...filter, colors });
  };

  return (
    <div className="insp-body ann-insp">
      <div className="ann-insp-head">
        <span className="ann-insp-count" title="按当前筛选显示的批注数">
          {loading ? "读取中…" : `${filteredCount} 条`}
          {filteredCount !== items.length && !loading ? ` / ${items.length}` : ""}
        </span>
        <button
          type="button"
          className="ann-insp-export"
          disabled={exporting || loading || !isTauri || filteredCount === 0}
          title={isTauri ? "导出为 Markdown 文件" : "预览模式不可用"}
          onClick={onExport}
        >
          {exporting ? "导出中…" : "导出 Markdown"}
        </button>
        {adapter.kind === "pdf" ? (
          <div className="ann-insp-more-wrap">
            <button
              type="button"
              className="ann-insp-more"
              aria-label="批注与摘录更多操作"
              title="更多"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              ⋯
            </button>
            {moreOpen ? (
              <div className="ann-insp-menu glass" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!isTauri || loading}
                  onClick={() => {
                    setMoreOpen(false);
                    void startExportAnnotatedPdf(adapter, filter.colors.length > 0 || filter.onlyNotes ? allGroups.flatMap((g) => g.items.map((a) => a.id)) : null);
                  }}
                >
                  导出带批注的新 PDF…
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="ann-filter" role="group" aria-label="筛选批注">
        {HIGHLIGHT_PALETTE.map((c) => {
          const on = filter.colors.includes(c.id);
          return (
            <button
              key={c.id}
              type="button"
              className={`ann-filter-dot dot-${c.id}${on ? " is-on" : ""}`}
              title={`只看${c.label}`}
              aria-label={`只看${c.label}`}
              aria-pressed={on}
              onClick={() => toggleColor(c.id)}
            />
          );
        })}
        <button
          type="button"
          className={`ann-filter-chip${filter.onlyNotes ? " is-on" : ""}`}
          aria-pressed={filter.onlyNotes}
          onClick={() => updateFilter({ ...filter, onlyNotes: !filter.onlyNotes })}
        >
          仅笔记
        </button>
        <select
          className="ann-sort"
          aria-label="排序与分组"
          value={filter.sort}
          onChange={(e) => updateFilter({ ...filter, sort: e.target.value as AnnotationSort })}
        >
          <option value="position">按位置分组</option>
          <option value="recent">最近修改</option>
        </select>
      </div>
      {loading ? (
        <div className="ann-insp-empty">正在读取批注…</div>
      ) : items.length === 0 ? (
        <div className="ann-insp-empty">
          还没有批注。
          <br />
          选中正文文字即可高亮或摘录。
        </div>
      ) : filteredCount === 0 ? (
        <div className="ann-insp-empty">当前筛选下没有批注。</div>
      ) : (
        <div className="ann-insp-list">
          {visibleGroups.map((g) => (
            <section key={g.key} className="ann-group">
              <div className="ann-group-head">
                <span>{g.title}</span>
                <span className="ann-group-count">{g.items.length}</span>
              </div>
              {g.items.map((a) => (
                <AnnotationCard key={a.id} a={a} onLocate={onLocate} onDelete={(x) => void onDelete(x)} onSaveNote={onSaveNote} />
              ))}
            </section>
          ))}
          {filteredCount > limit ? (
            <button type="button" className="ann-load-more" onClick={() => setLimit((n) => n + PAGE_STEP)}>
              显示更多（还有 {filteredCount - limit} 条）
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

// Re-export for callers that need the raw backend state of a docKey.
export { getDocState };