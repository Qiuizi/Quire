import { openPath } from "../stores/workspaceStore";
import {
  patchLibrary,
  selectLibraryPath,
  setLibraryCategory,
  useLibrary,
} from "../stores/libraryStore";
import { pickFiles } from "../services/system";
import { categoryLabel, useFilteredLibraryItems } from "./model";
import LibraryGrid from "./LibraryGrid";
import LibraryList from "./LibraryList";
import { IconOpenFile } from "../components/icons";

export default function LibraryView() {
  const { items, state } = useFilteredLibraryItems();
  const lib = useLibrary();
  const title = categoryLabel(lib.category);

  const onSelect = (path: string) => selectLibraryPath(path);
  const onOpen = (path: string) => {
    selectLibraryPath(path);
    void openPath(path);
  };
  const openLocalFiles = async () => {
    const paths = await pickFiles();
    for (const p of paths) await openPath(p);
  };

  const isEmptyAll = items.length === 0 && lib.query.trim() === "" && lib.category !== "favorites" && lib.category !== "open";

  return (
    <main className="lib-main" aria-label="书库">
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
    </main>
  );
}