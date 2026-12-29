import { useEffect, useReducer, useRef, useState, type MouseEvent } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import type { FlowAdapter, FlowViewBridge } from "../shared/flowAdapter";
import { saveProgress, getProgress } from "../../lib/progress";
import { updateRecentPositionEntry } from "../../stores/recentStore";
import { useTabView } from "../../stores/viewerStore";
import { showDialog } from "../../stores/notificationStore";
import { api as systemApi } from "../../services/system";
import { useAnnotationPulse } from "../../stores/annotationStore";
import type { Annotation } from "../adapter";
import { applyFlowAnnotations, applyFlowHighlights } from "./domHighlight";
import FlowEditor from "./FlowEditor";
import { getEditState, setEditViewMode, setEditing, useEditState } from "../../stores/editStore";
import { useSplit } from "../../stores/splitStore";
import { hasPendingCompanionQuote } from "../../workbench/companion/companionQuoteBus";
import { parseQuireOpenLink } from "../../workbench/companion/companionQuote";
import { jumpToCompanionBacklink } from "../../workbench/companion/companionBacklink";
import { isCompanionNotePath, samePath } from "../../lib/recent";

const SAVE_DELAY = 350;

export default function FlowView({ tabId }: { tabId: string }) {
  const adapter = useCurrentAdapter() as FlowAdapter;
  const [, force] = useReducer((x: number) => x + 1, 0);
  const view = useTabView(tabId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef(false);
  const saveTimer = useRef<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const pulse = useAnnotationPulse();
  const split = useSplit();
  const companionAutoRef = useRef(false);

  const openCompanionEditor = (forceSource: boolean) => {
    if (isCompanionNotePath(adapter.handle.path)) {
      const cur = getEditState(tabId);
      if (forceSource || !cur.viewModeManual) setEditViewMode(tabId, "source", false);
    }
    void setEditing(tabId, true, adapter);
  };

  useEffect(() => {
    const off = adapter.subscribe(force);
    return () => {
      off();
    };
  }, [adapter]);

  const decoded = adapter.getDecoded();
  const md = adapter.getMarkdown();
  const version = adapter.getVersion();
  const htmlKey = `${adapter.handle.docId}:${adapter.handle.rev}:${decoded?.text.length ?? 0}`;

  useEffect(() => {
    let cancelled = false;
    adapter.annotations
      .list()
      .then((list) => {
        if (!cancelled) setAnnotations(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [adapter, version]);

  /* Scroll → progress save + recent position. */
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !decoded) return;
    const path = adapter.handle.path;
    let raf = 0;
    const onScroll = () => {
      if (!restoredRef.current || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        const frac = Math.min(1, Math.max(0, scroller.scrollTop / max));
        if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          const root = articleRef.current;
          const headings = root ? Array.from(root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")) : [];
          const top = scroller.getBoundingClientRect().top + 96;
          let current: HTMLElement | null = null;
          for (const h of headings) {
            if (h.getBoundingClientRect().top <= top) current = h;
            else break;
          }
          saveProgress(path, {
            scrollFrac: Math.round(frac * 1000) / 1000,
            ...(current?.id ? { headingId: current.id } : {}),
            at: Date.now(),
          });
          updateRecentPositionEntry(path, `读至 ${Math.round(frac * 100)}%`);
        }, SAVE_DELAY);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    };
  }, [adapter, decoded, htmlKey]);

  /* Restore saved position once per document revision. */
  useEffect(() => {
    if (!decoded) return;
    restoredRef.current = false;
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const rec = getProgress(adapter.handle.path);
        const scroller = scrollRef.current;
        if (scroller && rec) {
          if (rec.headingId) {
            const el = articleRef.current?.querySelector<HTMLElement>(`#${CSS.escape(rec.headingId)}`);
            if (el) el.scrollIntoView({ block: "start" });
            else if (typeof rec.scrollFrac === "number") {
              scroller.scrollTop = rec.scrollFrac * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
            }
          } else if (typeof rec.scrollFrac === "number") {
            scroller.scrollTop = rec.scrollFrac * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
          }
        }
        restoredRef.current = true;
      });
    });
    return () => cancelAnimationFrame(id);
  }, [adapter, htmlKey, decoded]);

  /* Bridge for outline / bookmarks. */
  useEffect(() => {
    const bridge: FlowViewBridge = {
      scrollToHeading: (headingId: string) => {
        const el = articleRef.current?.querySelector<HTMLElement>(`#${CSS.escape(headingId)}`);
        if (!el) return false;
        el.scrollIntoView({ block: "start" });
        return true;
      },
      scrollToFrac: (frac: number) => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        scroller.scrollTop = Math.min(1, Math.max(0, frac)) * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      },
      getState: () => {
        const scroller = scrollRef.current;
        if (!scroller) return { scrollFrac: 0, progress: 0 };
        const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        const frac = Math.min(1, Math.max(0, scroller.scrollTop / max));
        const headings = articleRef.current
          ? Array.from(articleRef.current.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"))
          : [];
        const top = scroller.getBoundingClientRect().top + 96;
        let cur: HTMLElement | null = null;
        for (const h of headings) {
          if (h.getBoundingClientRect().top <= top) cur = h;
          else break;
        }
        return {
          scrollFrac: frac,
          progress: frac,
          headingId: cur?.id || undefined,
          headingTitle: cur?.textContent?.trim() || undefined,
        };
      },
    };
    adapter.bindView(bridge);
    return () => adapter.bindView(null);
  }, [adapter]);

  /* M2 annotation marks + pulse scroll; re-painted after search marks change so quotes stay visible. */
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    applyFlowAnnotations(root, annotations, pulse?.id ?? null);
    if (pulse?.id) {
      const mark = root.querySelector<HTMLElement>(`mark.flow-ann[data-ann-id="${CSS.escape(pulse.id)}"]`);
      mark?.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }, [annotations, pulse, version, decoded, htmlKey, view.searchOpen, view.searchQuery]);

  /* Search highlights follow viewerStore query/index + M2 case/whole-word options. */
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    applyFlowHighlights(root, view.searchOpen ? view.searchQuery : "", view.searchIndex, {
      caseSensitive: view.searchCaseSensitive,
      wholeWord: view.searchWholeWord,
    });
    if (view.searchOpen && view.searchHits.length > 0 && !root.querySelector("mark.flow-hit.current")) {
      const hit = view.searchHits[Math.min(view.searchIndex, view.searchHits.length - 1)];
      if (hit && typeof hit.ratio === "number") adapter.focusLocator({ kind: "ratio", ratio: hit.ratio });
    }
  }, [
    view.searchOpen,
    view.searchQuery,
    view.searchIndex,
    view.searchCaseSensitive,
    view.searchWholeWord,
    view.searchHits,
    version,
    decoded,
    htmlKey,
    adapter,
  ]);

  /* M3-Wire/M3-Fix: entering the companion note with a pending quote switches to single-column source editor. */
  useEffect(() => {
    const maybeEdit = (forceSource = true) => {
      if (hasPendingCompanionQuote(tabId)) openCompanionEditor(forceSource);
    };
    maybeEdit();
    const onQuote = (ev: Event) => {
      const d = (ev as CustomEvent<{ noteTabId?: string; notePath?: string }>).detail;
      if (!d) return;
      if (d.noteTabId === tabId || (d.notePath && samePath(adapter.handle.path, d.notePath))) maybeEdit(true);
    };
    window.addEventListener("quire:companion-quote", onQuote);
    return () => window.removeEventListener("quire:companion-quote", onQuote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, adapter, version]);

  /* M3-Fix: opening a companion note as the right-hand split pane defaults to single-column editing. */
  useEffect(() => {
    if (!split.splitTabId || split.splitTabId !== tabId) return;
    if (companionAutoRef.current || !isCompanionNotePath(adapter.handle.path)) return;
    companionAutoRef.current = true;
    if (!getEditState(tabId).editing) openCompanionEditor(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [split.splitTabId, tabId, adapter, version]);

  const onArticleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const qlink = target.closest<HTMLAnchorElement>("a.md-link-quire");
    if (qlink) {
      e.preventDefault();
      const link = parseQuireOpenLink(qlink.getAttribute("href") ?? "");
      if (link) void jumpToCompanionBacklink(link);
      return;
    }
    const ext = target.closest<HTMLAnchorElement>("a.md-link-external");
    if (!ext) return;
    e.preventDefault();
    const url = ext.dataset.externalHref;
    if (!url) return;
    showDialog({
      title: "打开外部链接",
      description: url,
      buttons: [
        { label: "取消" },
        {
          label: "在浏览器打开",
          primary: true,
          onClick: () => {
            void systemApi.openExternal(url).catch(() => undefined);
          },
        },
      ],
    });
  };

  const editState = useEditState(tabId);
  if (editState.editing) return <FlowEditor tabId={tabId} adapter={adapter} />;
  if (!decoded) return <div className="flow-loading">正在解码文本…</div>;

  return (
    <div className="flow-scroll" ref={scrollRef}>
      {decoded.hadReplacementChars && !dismissed ? (
        <div className="flow-notice" role="status">
          <span>部分字符无法识别，已用替代字符显示（{decoded.encoding}）</span>
          <button type="button" className="link-btn" onClick={() => setDismissed(true)}>关闭</button>
        </div>
      ) : null}
      {md && (md.blockedImages > 0 || md.blockedLinks > 0) ? (
        <div className="flow-blocked-note">
          已阻止 {md.blockedImages} 张远程图片 · {md.blockedLinks} 个外部链接
        </div>
      ) : null}
      <div className="flow-paper-wrap">
        <article
          ref={articleRef}
          className={adapter.kind === "markdown" ? "paper-sheet markdown-body" : "paper-sheet plain-body"}
          onClick={onArticleClick}
        >
          {adapter.kind === "markdown" && md ? (
            <div className="md-content" dangerouslySetInnerHTML={{ __html: md.html }} />
          ) : (
            <pre className="plain-text">{decoded.text}</pre>
          )}
        </article>
      </div>
    </div>
  );
}