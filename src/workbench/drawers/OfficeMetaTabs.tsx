import { useCallback, useEffect, useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { m2ErrorCode, type DocumentOutlineM2, type OutlineItemM2 } from "../../services/contractM2";
import { isTauri } from "../../services/env";
import { ipcM2 } from "../../services/ipcM2";
import { useTabView } from "../../stores/viewerStore";
import DocxOutlineTree from "./DocxOutlineTree";
import SlideThumbnailList from "./SlideThumbnailList";
import SheetList from "./SheetList";

type LoadState =
  | { status: "loading"; data: null; code: null }
  | { status: "ready"; data: DocumentOutlineM2; code: null }
  | { status: "error"; data: null; code: string };

function useOfficeOutline(adapter: AdapterRuntime) {
  const [state, setState] = useState<LoadState>({ status: "loading", data: null, code: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading", data: null, code: null });
    if (!isTauri || adapter.handle.docId < 0) {
      setState({ status: "error", data: null, code: "PREVIEW" });
      return;
    }
    ipcM2
      .getDocumentOutline(adapter.handle.docId, adapter.handle.rev)
      .then((data) => {
        if (!cancelled) setState({ status: "ready", data, code: null });
      })
      .catch((e) => {
        if (!cancelled) setState({ status: "error", data: null, code: m2ErrorCode(e) ?? "ERROR" });
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  return { state, retry };
}

function StateHint({ code, onRetry }: { code: string; onRetry: () => void }) {
  if (code === "PREVIEW") return <div className="wb-drawer-empty">浏览器预览暂不读取文档结构</div>;
  return (
    <div className="wb-drawer-empty wb-drawer-error">
      <span>目录读取失败（{code}）</span>
      <button type="button" className="wb-drawer-retry" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

/* ------------------------------ DOCX H1–H4 ------------------------------ */
export function DocxOutlineTab({ adapter }: { adapter: AdapterRuntime }) {
  const { state, retry } = useOfficeOutline(adapter);
  if (state.status === "loading") return <div className="wb-drawer-empty">正在读取标题结构…</div>;
  if (state.status === "error") return <StateHint code={state.code} onRetry={retry} />;
  const items = state.data.items ?? [];
  return (
    <>
      <DocxOutlineTree
        items={items}
        onSelect={(item: OutlineItemM2) => {
          const j = adapter as AdapterRuntime & { jumpToHeading?: (title: string) => void };
          if (j.jumpToHeading) j.jumpToHeading(item.title);
          else adapter.focusLocator?.(item.locator);
        }}
      />
      {state.data.truncated ? <div className="wb-drawer-note">标题较多，仅显示前 500 条</div> : null}
    </>
  );
}

/* ------------------------------ PPTX slides ------------------------------ */
export function SlidesTab({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const { state, retry } = useOfficeOutline(adapter);
  const view = useTabView(tabId);
  if (state.status === "loading") return <div className="wb-drawer-empty">正在读取幻灯片…</div>;
  if (state.status === "error") return <StateHint code={state.code} onRetry={retry} />;
  const slides = state.data.slides ?? [];
  return (
    <>
      <SlideThumbnailList
        slides={slides}
        activeIndex0={view.page}
        onSelect={(index0) => adapter.goToPage(index0)}
      />
      {state.data.truncated ? <div className="wb-drawer-note">幻灯片较多，仅显示前 500 页</div> : null}
    </>
  );
}

/* ------------------------------ XLSX sheets ------------------------------ */
interface XlsxLocLike {
  kind?: string;
  sheet?: string;
}
interface LastLocAdapter {
  getLastLocation?: () => XlsxLocLike | null;
}

export function SheetTab({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const { state, retry } = useOfficeOutline(adapter);
  const view = useTabView(tabId);
  const [locTick, setLocTick] = useState(0);
  useEffect(() => adapter.subscribe(() => setLocTick((n) => n + 1)), [adapter]);
  if (state.status === "loading") return <div className="wb-drawer-empty">正在读取工作表…</div>;
  if (state.status === "error") return <StateHint code={state.code} onRetry={retry} />;
  const sheets = state.data.sheets ?? [];
  const loc = (adapter as AdapterRuntime & LastLocAdapter).getLastLocation?.();
  const activeSheet = loc?.kind === "xlsx" ? (loc.sheet ?? null) : null;
  void tabId;
  void view;
  void locTick;
  return (
    <>
      <SheetList
        sheets={sheets}
        activeSheet={activeSheet}
        onSelect={(s) => {
          const office = adapter as AdapterRuntime & { jumpToSheet?: (name: string) => void };
          if (office.jumpToSheet) office.jumpToSheet(s.name);
          else adapter.focusLocator?.({ kind: "xlsx", sheetName: s.name, sheetIndex: s.index, range: "A1" });
        }}
      />
      {state.data.truncated ? <div className="wb-drawer-note">工作表或单元格较多，列表已截断</div> : null}
    </>
  );
}