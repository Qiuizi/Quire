import { useEffect, useMemo, useRef, useState } from "react";
import Logo from "../components/Logo";
import FileIcon from "../components/FileIcon";
import { IconClose, IconSearch } from "../components/icons";
import { activateTab, closeTab, showLibrary, useWorkspace } from "../stores/workspaceStore";
import WindowControls from "./WindowControls";

export default function TitleTabBar() {
  const ws = useWorkspace();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = () => setSearchOpen(true);
    window.addEventListener("quire:open-tab-search", open);
    return () => window.removeEventListener("quire:open-tab-search", open);
  }, []);

  useEffect(() => {
    if (searchOpen) {
      setQuery("");
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (searchBoxRef.current?.contains(t)) return;
      if ((t as HTMLElement).closest?.(".wb-tab-search-btn")) return;
      setSearchOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [searchOpen]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ws.tabs.filter((t) => !q || t.name.toLowerCase().includes(q));
  }, [ws.tabs, query]);

  const activeId = ws.showLibrary ? null : ws.activeTabId;

  return (
    <header className="wb-row1" data-tauri-drag-region>
      <div className="wb-row1-left" data-tauri-drag-region>
        <button type="button" className="wb-brand" title="Quire · 返回书库" onClick={showLibrary}>
          <Logo size={20} />
          <span className="wb-brand-name">Quire</span>
        </button>
      </div>

      {ws.tabs.length > 0 ? (
        <div className="wb-tabstrip" data-tauri-drag-region>
          {ws.tabs.map((t) => {
            const active = t.id === activeId;
            return (
              <div
                key={t.id}
                className={`wb-tab${active ? " is-active" : ""}${t.status === "error" ? " is-error" : ""}`}
                role="tab"
                aria-selected={active}
                title={t.name}
                onClick={() => activateTab(t.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void closeTab(t.id);
                  }
                }}
              >
                <FileIcon kind={t.legacyKind} size={14} className="wb-tab-icon" />
                <span className="wb-tab-name">{t.name}</span>
                <button
                  type="button"
                  className="wb-tab-close"
                  aria-label={`关闭 ${t.name}`}
                  title="关闭标签"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(t.id);
                  }}
                >
                  <IconClose size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="wb-icon-btn wb-tab-search-btn"
            title="搜索已打开的标签"
            aria-label="搜索已打开的标签"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <IconSearch size={14} />
          </button>
        </div>
      ) : (
        <div className="wb-row1-drag" data-tauri-drag-region />
      )}

      {searchOpen && ws.tabs.length > 0 ? (
        <div ref={searchBoxRef} className="wb-tab-search" role="dialog" aria-label="搜索已打开标签">
          <input
            ref={inputRef}
            className="wb-tab-search-input"
            placeholder="筛选已打开的标签…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchOpen(false);
              if (e.key === "Enter" && results[0]) {
                activateTab(results[0].id);
                setSearchOpen(false);
              }
            }}
          />
          <div className="wb-tab-search-list">
            {results.length === 0 ? (
              <div className="wb-tab-search-empty">没有匹配的标签</div>
            ) : (
              results.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`wb-tab-search-item${t.id === ws.activeTabId ? " is-active" : ""}`}
                  onClick={() => {
                    activateTab(t.id);
                    setSearchOpen(false);
                  }}
                >
                  <FileIcon kind={t.legacyKind} size={14} />
                  <span>{t.name}</span>
                </button>
              ))
            )}
          </div>
        </div>
      ) : null}

      <WindowControls />
    </header>
  );
}