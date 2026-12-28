import { useEffect, useRef, useState } from "react";
import type { AdapterRuntime, SearchHit } from "../../viewers/adapter";
import { getTab, setSearch, useTabView } from "../../stores/viewerStore";
import { IconChevronDown, IconChevronUp, IconClose, IconSearch } from "../../components/icons";
import { isTauri } from "../../services/env";
import { ipcM2 } from "../../services/ipcM2";
import type { DocumentSearchHitM2 } from "../../services/contractM2";

const MAX_HITS = 500;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
}

function mapM2Hit(h: DocumentSearchHitM2, index: number): SearchHit {
  const loc = h.locator;
  let page: number | null = null;
  let rects: SearchHit["rects"];
  if (loc?.kind === "pdf") {
    page = Math.max(0, loc.page - 1);
    rects = (loc.rects ?? []).map(([x, y, w, h]) => ({ x, y, w, h }));
  } else if (loc?.kind === "pptx") {
    page = Math.max(0, loc.slideIndex - 1);
  }
  const chars = Array.from(h.snippet);
  const matchText = chars.slice(h.matchStart, h.matchStart + h.matchLength).join("");
  return {
    id: `m2-${index}`,
    page,
    snippet: h.snippet,
    quads: [],
    ...(rects && rects.length > 0 ? { rects } : {}),
    ratio: clamp01(h.ratio),
    pageOnly: h.pageOnly,
    ...(loc ? { locator: loc } : {}),
    matchText,
  };
}

export default function FindBar({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const view = useTabView(tabId);
  const [text, setText] = useState(view.searchQuery);
  const [caseOn, setCaseOn] = useState(view.searchCaseSensitive);
  const [wholeOn, setWholeOn] = useState(view.searchWholeWord);
  const inputRef = useRef<HTMLInputElement>(null);
  const ctrlRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      ctrlRef.current?.abort();
    };
  }, []);

  /* External query injection (selection toolbar "在文档内搜索"). */
  useEffect(() => {
    if (view.searchQuery !== text) setText(view.searchQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.searchQuery]);

  const hasCjk = /[\u3400-\u9fff\uf900-\ufaff]/.test(text);

  useEffect(() => {
    if (hasCjk && wholeOn) setWholeOn(false);
  }, [hasCjk, wholeOn]);

  useEffect(() => {
    const seq = ++seqRef.current;
    ctrlRef.current?.abort();
    const q = text;
    setSearch(tabId, {
      searchQuery: q,
      searchHits: [],
      searchIndex: 0,
      searchPartial: q.trim().length > 0,
      searchCaseSensitive: caseOn,
      searchWholeWord: wholeOn,
      searchTicks: [],
      searchPageOnly: false,
      searchTruncated: false,
    });
    if (!q.trim()) return;
    const timer = window.setTimeout(() => {
      if (isTauri && adapter.handle.docId >= 0) {
        void ipcM2
          .documentSearch(adapter.handle.docId, adapter.handle.rev, q, caseOn, wholeOn, MAX_HITS)
          .then((res) => {
            if (seq !== seqRef.current) return;
            const hits = res.hits.map(mapM2Hit);
            const ticks = hits.map((h) => clamp01(h.ratio ?? 0));
            setSearch(tabId, {
              searchHits: hits,
              searchPartial: false,
              searchIndex: 0,
              searchTicks: ticks,
              searchPageOnly: hits.some((h) => h.pageOnly) || res.pageOnlyPages.length > 0,
              searchTruncated: res.truncated,
            });
          })
          .catch(() => {
            if (seq !== seqRef.current) return;
            setSearch(tabId, { searchHits: [], searchPartial: false, searchTicks: [] });
          });
        return;
      }
      // Browser preview / non-backend fallback: adapter-local search stream.
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      void (async () => {
        const acc: SearchHit[] = [];
        try {
          for await (const hit of adapter.search(q, ctrl.signal)) {
            if (ctrl.signal.aborted || seq !== seqRef.current) return;
            acc.push(hit);
            if (acc.length >= MAX_HITS) break;
          }
          if (ctrl.signal.aborted || seq !== seqRef.current) return;
          const pageCount = getTab(tabId).pageCount ?? 0;
          const ticks = acc.map((h, i) =>
            h.page != null && pageCount > 1 ? clamp01(h.page / (pageCount - 1)) : acc.length > 1 ? i / (acc.length - 1) : 0,
          );
          setSearch(tabId, {
            searchHits: [...acc],
            searchPartial: false,
            searchIndex: 0,
            searchTicks: ticks,
          });
        } catch (e) {
          if (ctrl.signal.aborted || seq !== seqRef.current) return;
          const code = (e as { code?: string; name?: string } | null)?.code;
          const name = (e as { name?: string } | null)?.name;
          if (code === "RENDER_CANCELLED" || name === "AbortError") return;
          setSearch(tabId, { searchHits: [...acc], searchPartial: false });
        }
      })();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [text, caseOn, wholeOn, adapter, tabId]);

  const hits = view.searchHits;
  const total = hits.length;
  const idx = total > 0 ? Math.min(view.searchIndex, total - 1) : 0;
  const activeHit = total > 0 ? hits[idx] : null;

  /* Office / Flow active-hit focus (PDF handles page jump + scroll inside PdfViewer). */
  useEffect(() => {
    if (!view.searchOpen || !activeHit) return;
    if (adapter.kind === "docx" || adapter.kind === "pptx" || adapter.kind === "xlsx") {
      adapter.focusSearchHit?.(activeHit);
    }
  }, [adapter, activeHit, view.searchOpen]);

  const move = (dir: 1 | -1) => {
    if (total === 0) return;
    setSearch(tabId, { searchIndex: (idx + dir + total) % total });
  };
  const close = () => {
    ctrlRef.current?.abort();
    seqRef.current += 1;
    setSearch(tabId, {
      searchOpen: false,
      searchHits: [],
      searchPartial: false,
      searchTicks: [],
      searchPageOnly: false,
      searchTruncated: false,
    });
    inputRef.current?.blur();
    const host = document.querySelector<HTMLElement>(".canvas-host:not([hidden]) .pdf-scroll, .canvas-host:not([hidden]) .flow-scroll");
    host?.focus?.();
  };

  let countText = "";
  if (text.trim()) {
    if (total === 0) countText = view.searchPartial ? "搜索中…" : "无结果";
    else countText = `${idx + 1} / ${total}${view.searchTruncated ? "+" : ""}${view.searchPartial ? "…" : ""}`;
  }

  return (
    <div className="wb-findbar glass" role="search" aria-label="在文档中查找">
      <IconSearch size={14} />
      <input
        ref={inputRef}
        className="wb-findbar-input"
        placeholder="查找…"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setSearch(tabId, { searchQuery: e.target.value });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            move(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
      />
      {activeHit?.pageOnly ? (
        <span className="wb-findbar-pageonly" title="该命中只能定位到页">已定位到页</span>
      ) : null}
      {countText ? <span className="wb-findbar-count" title={view.searchTruncated ? "结果过多，仅显示前 500 条" : undefined}>{countText}</span> : null}
      <button
        type="button"
        className={`wb-findbar-btn wb-findbar-toggle${caseOn ? " is-on" : ""}`}
        title="区分大小写"
        aria-label="区分大小写"
        aria-pressed={caseOn}
        onClick={() => setCaseOn((v) => !v)}
      >
        <span>Aa</span>
      </button>
      <button
        type="button"
        className={`wb-findbar-btn wb-findbar-toggle${wholeOn ? " is-on" : ""}`}
        title={hasCjk ? "中文查询不支持全词匹配" : "全词匹配"}
        aria-label="全词匹配"
        aria-pressed={wholeOn}
        disabled={!text.trim() || hasCjk}
        onClick={() => setWholeOn((v) => !v)}
      >
        <span>ab</span>
      </button>
      <button type="button" className="wb-findbar-btn" title="上一个 (Shift+Enter)" disabled={total === 0} onClick={() => move(-1)}>
        <IconChevronUp size={14} />
      </button>
      <button type="button" className="wb-findbar-btn" title="下一个 (Enter)" disabled={total === 0} onClick={() => move(1)}>
        <IconChevronDown size={14} />
      </button>
      <button type="button" className="wb-findbar-btn" title="关闭 (Esc)" onClick={close}>
        <IconClose size={13} />
      </button>
    </div>
  );
}