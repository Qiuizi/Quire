import { useEffect, useRef, useState } from "react";
import type { AdapterRuntime, SearchHit } from "../../viewers/adapter";
import { getTab, setSearch, useTabView } from "../../stores/viewerStore";
import { IconChevronDown, IconChevronUp, IconClose, IconSearch } from "../../components/icons";

const MAX_HITS = 500;

export default function FindBar({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const view = useTabView(tabId);
  const [text, setText] = useState(view.searchQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const ctrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      ctrlRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      ctrlRef.current?.abort();
      const q = text;
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      setSearch(tabId, { searchQuery: q, searchHits: [], searchIndex: 0, searchPartial: q.trim().length > 0 });
      if (!q.trim()) return;
      (async () => {
        const acc: SearchHit[] = [];
        let lastFlush = 0;
        const flush = () => {
          lastFlush = Date.now();
          if (!ctrl.signal.aborted) setSearch(tabId, { searchHits: [...acc], searchPartial: true });
        };
        try {
          for await (const hit of adapter.search(q, ctrl.signal)) {
            if (ctrl.signal.aborted) return;
            acc.push(hit);
            if (acc.length >= MAX_HITS) break;
            if (acc.length === 1 || Date.now() - lastFlush > 60) flush();
          }
          if (ctrl.signal.aborted) return;
          const cur = getTab(tabId).searchIndex;
          setSearch(tabId, {
            searchHits: [...acc],
            searchPartial: false,
            searchIndex: acc.length ? Math.min(cur, acc.length - 1) : 0,
          });
        } catch (e) {
          if (ctrl.signal.aborted) return;
          const code = (e as { code?: string; name?: string } | null)?.code;
          const name = (e as { name?: string } | null)?.name;
          if (code === "RENDER_CANCELLED" || name === "AbortError") return;
          setSearch(tabId, { searchHits: [...acc], searchPartial: false });
        }
      })();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [text, adapter, tabId]);

  const hits = view.searchHits;
  const total = hits.length;
  const idx = total > 0 ? Math.min(view.searchIndex, total - 1) : 0;
  const move = (dir: 1 | -1) => {
    if (total === 0) return;
    setSearch(tabId, { searchIndex: (idx + dir + total) % total });
  };
  const close = () => {
    ctrlRef.current?.abort();
    setSearch(tabId, { searchOpen: false });
  };

  let countText: string;
  if (!text.trim()) countText = "";
  else if (total === 0) countText = view.searchPartial ? "搜索中…" : "无结果";
  else countText = `${idx + 1} / ${total}${view.searchPartial ? "…" : ""}`;

  return (
    <div className="wb-findbar" role="search" aria-label="在文档中查找">
      <IconSearch size={14} />
      <input
        ref={inputRef}
        className="wb-findbar-input"
        placeholder="查找…"
        value={text}
        onChange={(e) => setText(e.target.value)}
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
      <span className="wb-findbar-count">{countText}</span>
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