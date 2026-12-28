import { useEffect, useMemo, useState } from "react";
import { openPath } from "../stores/workspaceStore";
import {
  buildM3Filter,
  patchLibrary,
  selectLibraryPath,
  setLibraryCategory,
  setM3TagsExpanded,
  toggleM3Starred,
  toggleM3Tag,
  useLibrary,
  useM3Library,
} from "../stores/libraryStore";
import { pickFiles } from "../services/system";
import { categoryLabel, useFilteredLibraryItems, type LibraryItem } from "./model";
import LibraryGrid from "./LibraryGrid";
import LibraryList from "./LibraryList";
import LibrarySidebar from "./LibrarySidebar";
import { IconOpenFile } from "../components/icons";
import { ipcM3 } from "../services/ipcM3";
import { isTauri } from "../services/env";
import type { LibraryItem as BackendLibraryItem, LibraryTag } from "../services/contractM3";
import { splitPath } from "../lib/recent";

function fromBackend(item: BackendLibraryItem): LibraryItem {
  const parsed = item.lastOpenedAt ? Date.parse(item.lastOpenedAt) : 0;
  return {
    path: item.path,
    name: item.title || item.path.split(/[\\/]/).pop() || item.path,
    kind: item.kind,
    size: 0,
    dir: splitPath(item.path).dir,
    at: Number.isFinite(parsed) ? parsed : 0,
    favorite: item.starred,
    open: false,
    docKey: item.docKey,
    tags: item.tags,
    starred: item.starred,
  };
}

export default function LibraryView() {
  const { items: localItems, state } = useFilteredLibraryItems();
  const lib = useLibrary();
  const m3 = useM3Library();
  const [tags, setTags] = useState<LibraryTag[]>([]);
  const [tagError, setTagError] = useState<string | null>(null);
  const [backendItems, setBackendItems] = useState<LibraryItem[] | null>(null);
  const [tick, setTick] = useState(0);
  const title = categoryLabel(lib.category);

  /* Tags are shared truth (library_tags_list); browser preview keeps a tiny in-memory list. */
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    ipcM3.libraryTagsList().then((rows) => { if (alive) setTags(rows); }).catch(() => undefined);
    return () => { alive = false; };
  }, [tick]);

  /* First load probes whether the M3 truth library has any imported documents. */
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    ipcM3.libraryList(undefined, "lastOpened", 500).then((res) => {
      if (!alive) return;
      if (res.items.length > 0) setBackendItems(res.items.map(fromBackend));
      else setBackendItems(null);
    }).catch(() => { if (alive) setBackendItems(null); });
    return () => { alive = false; };
  }, [tick]);

  /* Sidebar filter / query follow-ups once the library has backend documents. */
  useEffect(() => {
    if (!isTauri || backendItems === null) return;
    let alive = true;
    const filter = buildM3Filter(m3, lib.query.trim() || undefined);
    const sort = lib.sort === "name" || lib.sort === "kind" ? "title" : "lastOpened";
    ipcM3.libraryList(filter, sort, 500)
      .then((res) => { if (alive) setBackendItems(res.items.map(fromBackend)); })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m3.starredOnly, m3.selectedTagIds.join(","), lib.query, lib.sort, tick]);

  useEffect(() => {
    const onChanged = () => setTick((t) => t + 1);
    window.addEventListener("quire:library-changed", onChanged);
    return () => window.removeEventListener("quire:library-changed", onChanged);
  }, []);

  const fallbackItems = useMemo(() => {
    let list = localItems;
    if (m3.starredOnly) list = list.filter((it) => it.favorite);
    if (m3.selectedTagIds.length > 0) {
      list = list.filter((it) => {
        const ids = it.tags?.map((t) => t.id) ?? [];
        return m3.selectedTagIds.some((id) => ids.includes(id));
      });
    }
    return list;
  }, [localItems, m3.starredOnly, m3.selectedTagIds]);

  const items = backendItems !== null ? backendItems : fallbackItems;

  const onSelect = (path: string) => selectLibraryPath(path);
  const onOpen = (path: string) => {
    selectLibraryPath(path);
    void openPath(path);
  };
  const openLocalFiles = async () => {
    const paths = await pickFiles();
    for (const p of paths) await openPath(p);
  };
  const onAddTag = (name: string, color: string | null) => {
    setTagError(null);
    if (!isTauri) {
      const id = Math.max(0, ...tags.map((t) => t.id)) + 1;
      const next: LibraryTag = { id, name, color: (color ?? "slate") as LibraryTag["color"], sortOrder: tags.length, docCount: 0 };
      setTags([...tags, next]);
      return;
    }
    ipcM3.libraryTagsCreate(name, color)
      .then((tag) => { setTags((prev) => [...prev, tag]); setTick((t) => t + 1); })
      .catch((e) => {
        const code = (e as { code?: string })?.code;
        setTagError(code === "TAG_EXISTS" ? "同名标签已存在" : "新建标签失败");
      });
  };

  const isEmptyAll = items.length === 0 && lib.query.trim() === "" && lib.category !== "favorites" && lib.category !== "open";

  return (
    <main className="lib-main lib-main-m3" aria-label="书库">
      <LibrarySidebar
        tags={tags}
        starredOnly={m3.starredOnly}
        selectedTagIds={m3.selectedTagIds}
        tagsExpanded={m3.tagsExpanded}
        tagError={tagError}
        onToggleStarred={toggleM3Starred}
        onToggleTag={toggleM3Tag}
        onAddTag={onAddTag}
        onToggleExpanded={() => { setTagError(null); setM3TagsExpanded(!m3.tagsExpanded); }}
      />
      <div className="lib-main-content">
        <div className="lib-head">
          <h1 className="lib-title">{title}</h1>
          <span className="lib-count">{items.length} 个文档</span>
          {lib.query.trim() ? (
            <button type="button" className="lib-clear-query" onClick={() => patchLibrary({ query: "" })}>
              清除搜索
            </button>
          ) : null}
        </div>

        {items.length === 0 ? (
          <div className="lib-empty">
            {isEmptyAll ? (
              <>
                <div className="lib-empty-icon" aria-hidden="true"><IconOpenFile size={28} /></div>
                <div className="lib-empty-title">书库还是空的</div>
                <div className="lib-empty-desc">选择本地文件，或直接拖进窗口</div>
                <button type="button" className="btn btn-primary lib-empty-open" onClick={() => void openLocalFiles()}>
                  + 打开本地文件
                </button>
              </>
            ) : m3.starredOnly || m3.selectedTagIds.length > 0 ? (
              <>
                <div className="lib-empty-title">没有匹配筛选的文档</div>
                <div className="lib-empty-desc">调整星标或标签筛选，或回到全部文档。</div>
                <button type="button" className="btn" onClick={() => { if (m3.starredOnly) toggleM3Starred(); for (const id of [...m3.selectedTagIds]) toggleM3Tag(id); }}>清除筛选</button>
              </>
            ) : lib.category === "favorites" ? (
              <>
                <div className="lib-empty-title">还没有收藏</div>
                <div className="lib-empty-desc">在文档卡片右上角点击星标即可收藏。</div>
                <button type="button" className="btn" onClick={() => setLibraryCategory("all")}>查看全部文档</button>
              </>
            ) : lib.category === "open" ? (
              <>
                <div className="lib-empty-title">当前没有打开的文档</div>
                <div className="lib-empty-desc">从书库打开一份文档后，它会出现在这里。</div>
                <button type="button" className="btn" onClick={() => setLibraryCategory("all")}>查看全部文档</button>
              </>
            ) : (
              <>
                <div className="lib-empty-title">没有匹配的文档</div>
                <div className="lib-empty-desc">换个关键词，或切换到「全部文档」。</div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    patchLibrary({ query: "" });
                    setLibraryCategory("all");
                  }}
                >
                  查看全部文档
                </button>
              </>
            )}
          </div>
        ) : lib.viewMode === "list" ? (
          <LibraryList items={items} selectedPath={lib.selectedPath} onSelect={onSelect} onOpen={onOpen} />
        ) : (
          <LibraryGrid items={items} selectedPath={lib.selectedPath} onSelect={onSelect} onOpen={onOpen} />
        )}
      </div>
    </main>
  );
}