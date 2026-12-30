import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { closePalette, setPaletteQuery, setPaletteScope, useCommandPalette, type PaletteScope } from "../../stores/commandPaletteStore";
import { getWorkspace, openPath, activateTab, showLibrary, useWorkspace } from "../../stores/workspaceStore";
import { setDrawerSegment, setLeftOpen, toggleLeft, toggleRight, useLayout } from "../../stores/layoutStore";
import { useTheme } from "../../stores/appearanceStore";
import { useLibraryItems } from "../../library/model";
import { useRecentEntries } from "../../stores/recentStore";
import { setSearch } from "../../stores/viewerStore";
import { pickFiles } from "../../services/system";
import { isTauri } from "../../services/env";
import { ipcM2 } from "../../services/ipcM2";
import { m2ErrorCode, type DocumentHitM2, type FulltextHitM2, type M2Anchor } from "../../services/contractM2";
import { samePath } from "../../lib/recent";
import { IconCommand, IconSearch } from "../../components/icons";
import { openSplitWithAnother } from "../../stores/splitStore";
import { getAutoSaveOriginal, setAutoSaveOriginal } from "../../stores/editStore";
import { enterPageOps } from "../../viewers/pdf/pageops/pageOpsModel";
import { startExportAnnotatedPdf } from "../pdfExportController";
import { runPrintForTab } from "../print/printMenu";

interface Entry {
  key: string;
  group: "recent" | "docs" | "fulltext" | "commands";
  label: string;
  sub?: string;
  tag?: string;
  locator?: M2Anchor | null;
  path?: string;
  run?: () => void | Promise<void>;
}

const GROUP_TITLE: Record<Entry["group"], string> = {
  recent: "最近打开",
  docs: "文档",
  fulltext: "全文命中",
  commands: "命令",
};

const SCOPE_LABEL: Record<PaletteScope, string> = { all: "全部", documents: "文档", fulltext: "全文", commands: "命令" };
const SCOPE_ORDER: PaletteScope[] = ["all", "documents", "fulltext", "commands"];

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="wb-cmd-mark">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

function waitAdapter(path: string) {
  return new Promise<import("../../viewers/adapter").AdapterRuntime | null>((resolve) => {
    let tries = 0;
    const poll = () => {
      const rec = getWorkspace().tabs.find((t) => samePath(t.path, path));
      if (rec?.adapter && rec.status === "open") return resolve(rec.adapter);
      tries += 1;
      if (tries >= 30) return resolve(rec?.adapter ?? null);
      window.setTimeout(poll, 80);
    };
    poll();
  });
}

async function openLocated(path: string, locator?: M2Anchor | null) {
  closePalette();
  await openPath(path);
  if (!locator) return;
  const ws = getWorkspace();
  const rec = ws.tabs.find((t) => samePath(t.path, path));
  if (rec) activateTab(rec.id);
  const adapter = await waitAdapter(path);
  adapter?.focusLocator?.(locator);
}

export default function CommandPalette({ onOpenSettings }: { onOpenSettings: () => void }) {
  const state = useCommandPalette();
  const ws = useWorkspace();
  const layout = useLayout();
  const theme = useTheme();
  const items = useLibraryItems();
  const recent = useRecentEntries();
  const [backendRecent, setBackendRecent] = useState<DocumentHitM2[]>([]);
  const [ftHits, setFtHits] = useState<FulltextHitM2[]>([]);
  const [docHits, setDocHits] = useState<DocumentHitM2[]>([]);
  const [indexState, setIndexState] = useState<string>("empty");
  const [ftLoading, setFtLoading] = useState(false);
  const [ftNote, setFtNote] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);

  const query = state.query;
  const q = query.trim();

  useEffect(() => {
    if (!state.open) return;
    setActive(0);
    setFtHits([]);
    setDocHits([]);
    setFtNote(null);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    if (!isTauri) return;
    ipcM2
      .libraryRecent(8)
      .then((rows) => setBackendRecent(rows))
      .catch(() => setBackendRecent([]));
  }, [state.open]);

  /* Fulltext via M2 library_search (120ms debounce); cancel stale requests. */
  useEffect(() => {
    if (!state.open) return;
    if (!q || !isTauri || state.scope === "documents") {
      seqRef.current += 1;
      setFtHits([]);
      setDocHits([]);
      setFtLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    const requestId = `palette-${Date.now()}-${seq}`;
    setFtLoading(true);
    setFtNote(null);
    const timer = window.setTimeout(() => {
      ipcM2
        .librarySearch(q, state.scope === "commands" ? "all" : state.scope, 20, requestId)
        .then((res) => {
          if (seq !== seqRef.current) return;
          setFtHits(res.fulltext);
          setDocHits(res.documents);
          setIndexState(res.indexState);
          setFtLoading(false);
          if (res.indexState === "building" || res.indexState === "empty") setFtNote("正在建立索引…");
        })
        .catch((e) => {
          if (seq !== seqRef.current) return;
          setFtHits([]);
          setDocHits([]);
          setFtLoading(false);
          if (m2ErrorCode(e) === "INDEX_NOT_READY") setFtNote("正在建立索引…");
          else setFtNote(null);
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [q, state.open, state.scope]);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const wantRecent = state.scope === "all" || state.scope === "documents";
    const wantFt = state.scope === "all" || state.scope === "fulltext";
    const wantCmd = state.scope === "all" || state.scope === "commands";
    if (!q && wantRecent) {
      const seen = new Set<string>();
      backendRecent.slice(0, 8).forEach((r) => {
        if (r.missing || seen.has(r.path.toLowerCase())) return;
        seen.add(r.path.toLowerCase());
        out.push({ key: `recent:${r.path}`, group: "recent", label: r.title || r.path, sub: r.path, tag: r.kind, path: r.path });
      });
      recent.slice(0, 8).forEach((r) => {
        if (seen.has(r.path.toLowerCase())) return;
        seen.add(r.path.toLowerCase());
        out.push({ key: `recent:${r.path}`, group: "recent", label: r.name, sub: r.path, tag: r.kind, path: r.path });
      });
    }
    if (q && wantRecent) {
      const seen = new Set<string>();
      const local = items.filter((it) => it.name.toLowerCase().includes(q.toLowerCase()) || it.path.toLowerCase().includes(q.toLowerCase()));
      local.slice(0, 6).forEach((it) => {
        seen.add(it.path.toLowerCase());
        out.push({ key: `doc:${it.path}`, group: "docs", label: it.name, sub: it.dir, tag: it.kind, path: it.path });
      });
      docHits.slice(0, 6).forEach((d) => {
        if (d.missing || seen.has(d.path.toLowerCase())) return;
        seen.add(d.path.toLowerCase());
        out.push({ key: `doc:${d.path}`, group: "docs", label: d.title || d.path, sub: d.path, tag: d.kind, path: d.path });
      });
    }
    if (q && wantFt && state.scope !== "commands") {
      ftHits.forEach((h, i) => {
        out.push({
          key: `ft:${i}:${h.path}`,
          group: "fulltext",
          label: h.snippet,
          sub: `${h.title} · ${h.locationLabel}`,
          tag: h.kind,
          path: h.path,
          locator: h.locator,
        });
      });
    }
    if (wantCmd) {
      const activeId = ws.activeTabId;
      const activeTab = activeId ? ws.tabs.find((t) => t.id === activeId) : null;
      const canPdfOps = activeTab?.adapter?.kind === "pdf";
      const cmds: Array<{ label: string; hint: string; run: () => void | Promise<void> }> = [
        { label: "打开文件…", hint: "选择本地文档", run: async () => (await pickFiles()).forEach((p) => void openPath(p)) },
        { label: "返回书库", hint: "查看最近与收藏", run: () => showLibrary() },
        { label: "切换左侧抽屉", hint: layout.leftOpen ? "收起" : "展开", run: () => toggleLeft() },
        { label: "切换右侧检查器", hint: layout.rightOpen ? "收起" : "展开", run: () => toggleRight() },
        { label: "切换主题", hint: theme.resolved === "dark" ? "切换到浅色" : "切换到深色", run: () => theme.toggle() },
        { label: "打开设置", hint: "偏好与外观", run: () => onOpenSettings() },
        ...(activeId
          ? [{ label: "分屏对照阅读", hint: "左右并排两个标签，同步滚动", run: () => openSplitWithAnother() }]
          : []),
        ...(activeId && canPdfOps
          ? [{
              label: "页面管理",
              hint: "多列缩略图网格：重排 / 旋转 / 删除 / 合并 / 拆分",
              run: async () => {
                const adapter = activeTab?.adapter;
                if (!adapter) return;
                setLeftOpen(true);
                setDrawerSegment("thumbnails");
                await enterPageOps(activeId, adapter);
              },
            }]
          : []),
        {
          label: "新建…",
          hint: "Ctrl+N · Markdown / 纯文本 / DOCX / XLSX / CSV 模板",
          run: async () => { window.dispatchEvent(new CustomEvent("quire:new-document")); },
        },
        {
          label: "切换自动保存原件",
          hint: getAutoSaveOriginal() ? "当前：开（默认关闭）" : "当前：关（仅本地草稿防丢）",
          run: () => setAutoSaveOriginal(!getAutoSaveOriginal()),
        },
        ...(activeId
          ? [{ label: "聚焦文档内查找", hint: "Ctrl+F", run: () => setSearch(activeId, { searchOpen: true }) }]
          : []),
        ...(activeId && activeTab?.adapter
          ? [
              {
                label: "打印预览…",
                hint: "Ctrl+P · 内置打印预览（PPTX 暂不支持）",
                run: async () => { if (activeTab.adapter) await runPrintForTab(activeTab.adapter); },
              },
              {
                label: activeTab.adapter?.kind === "pptx" ? "导出 PDF…（PPTX 暂不支持）" : "导出 PDF…",
                hint: activeTab.adapter?.kind === "pptx" ? "PPTX 暂不支持导出 PDF" : "内置导出 PDF，保留原文件",
                run: async () => { if (activeTab.adapter) await runPrintForTab(activeTab.adapter); },
              },
              {
                label: "导出为 Markdown…",
                hint: "导出正文为 Markdown（图片三模式、可选批注）",
                run: async () => { if (activeTab.adapter) window.dispatchEvent(new CustomEvent("quire:open-markdown-export", { detail: { tabId: activeTab.adapter.handle.tabId ?? undefined } })); },
              },
            ]
          : []),
        ...(activeId && activeTab?.adapter?.kind === "pdf"
          ? [
              {
                label: "导出带批注的新 PDF…",
                hint: "仅导出为新文件，绝不覆盖原 PDF",
                run: async () => { if (activeTab.adapter) await startExportAnnotatedPdf(activeTab.adapter); },
              },
            ]
          : []),
        ...(activeId && activeTab?.adapter?.kind === "pptx"
          ? [
              {
                label: "开始 PPTX 放映",
                hint: "全屏演示 · 方向键翻页 · Esc 退出",
                run: () => { window.dispatchEvent(new CustomEvent("quire:start-presenter", { detail: { startIndex: 0 } })); },
              },
            ]
          : []),
      ];
      cmds
        .filter((c) => !q || c.label.toLowerCase().includes(q.toLowerCase()))
        .forEach((c, i) =>
          out.push({
            key: `cmd:${i}:${c.label}`,
            group: "commands",
            label: c.label,
            sub: c.hint,
            run: async () => {
              closePalette();
              await c.run();
            },
          }),
        );
    }
    return out;
  }, [q, state.scope, backendRecent, recent, items, docHits, ftHits, ws.activeTabId, ws.tabs, layout.leftOpen, layout.rightOpen, theme, onOpenSettings]);

  useEffect(() => {
    setActive(0);
  }, [entries.length, q, state.scope]);

  /* Hooks must run unconditionally: this effect has to stay above the early return. */
  useEffect(() => {
    if (!state.open) return;
    const el = listRef.current?.querySelector<HTMLElement>(".wb-cmd-row.is-active");
    el?.scrollIntoView({ block: "nearest" });
  }, [active, state.open]);

  if (!state.open) return null;

  const runEntry = (e: Entry | undefined) => {
    if (!e) return;
    if (e.run) {
      void e.run();
      return;
    }
    if (e.path) void openLocated(e.path, e.locator);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (entries.length > 0) setActive((i) => (i + 1) % entries.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (entries.length > 0) setActive((i) => (i - 1 + entries.length) % entries.length);
    } else if (e.key === "Tab") {
      e.preventDefault();
      const cur = SCOPE_ORDER.indexOf(state.scope);
      const next = SCOPE_ORDER[(cur + (e.shiftKey ? SCOPE_ORDER.length - 1 : 1)) % SCOPE_ORDER.length];
      setPaletteScope(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runEntry(entries[active]);
    }
  };

  let lastGroup: Entry["group"] | null = null;
  let runningIndex = -1;
  const rows: ReactNode[] = [];
  entries.forEach((e) => {
    runningIndex += 1;
    const idx = runningIndex;
    if (e.group !== lastGroup) {
      lastGroup = e.group;
      rows.push(
        <div key={`g:${e.group}`} className="wb-cmd-group">
          {GROUP_TITLE[e.group]}
          {e.group === "fulltext" && ftLoading ? <span className="wb-cmd-group-note">搜索中…</span> : null}
        </div>,
      );
    }
    rows.push(
      <button
        key={e.key}
        type="button"
        className={`wb-cmd-row${idx === active ? " is-active" : ""}`}
        onMouseEnter={() => setActive(idx)}
        onMouseDown={(ev) => ev.preventDefault()}
        onClick={() => runEntry(e)}
      >
        <span className="wb-cmd-row-main">
          <span className="wb-cmd-row-label">
            <Highlight text={e.label} query={q} />
          </span>
          {e.sub ? <span className="wb-cmd-row-sub">{e.sub}</span> : null}
        </span>
        {e.tag ? <span className="wb-cmd-row-tag">{e.tag}</span> : null}
      </button>,
    );
  });

  const empty = entries.length === 0 && !ftLoading;
  const showFtNote = (state.scope === "all" || state.scope === "fulltext") && q && (ftNote || (indexState === "building" && ftHits.length === 0));

  return (
    <div
      className="wb-cmd-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) closePalette();
      }}
    >
      <div className="wb-command-palette glass" role="dialog" aria-label="命令面板" onKeyDown={onKeyDown}>
        <div className="wb-cmd-input-row">
          <IconSearch size={15} />
          <input
            ref={inputRef}
            className="wb-cmd-input"
            placeholder="搜索文档、全文或命令…"
            value={query}
            onChange={(e) => setPaletteQuery(e.target.value)}
            aria-label="搜索文档、全文或命令"
          />
          <span className="wb-cmd-scope" title="Tab 切换范围">
            {SCOPE_LABEL[state.scope]}
          </span>
          <kbd className="wb-cmd-kbd">Esc</kbd>
        </div>
        <div className="wb-cmd-results" ref={listRef} role="listbox">
          {rows}
          {showFtNote ? <div className="wb-cmd-note">正在建立索引…</div> : null}
          {ftNote && indexState === "empty" && ftHits.length > 0 ? <div className="wb-cmd-note">{ftNote}</div> : null}
          {empty ? (
            <div className="wb-cmd-empty">
              {q ? "没有匹配的文档、全文命中或命令" : "输入关键词搜索文档、全文或命令"}
              {q && !isTauri ? <span className="wb-cmd-empty-sub">浏览器预览不含全文索引</span> : null}
            </div>
          ) : null}
        </div>
        <div className="wb-cmd-foot">
          <span>↑↓ 选择</span>
          <span>Enter 打开</span>
          <span>Tab 切换范围</span>
          <span>Esc 关闭</span>
          <span className="wb-cmd-foot-brand">
            <IconCommand size={11} /> Quire
          </span>
        </div>
      </div>
    </div>
  );
}


