import { openPath } from "../stores/workspaceStore";
import {
  patchLibrary,
  selectLibraryPath,
  setLibraryCategory,
  useLibrary,
} from "../stores/libraryStore";
import { isTauri } from "../services/system";
import { registerPreviewText } from "../services/preview";
import { SAMPLE_MD, SAMPLE_NAME } from "../reader/sample";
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
  const openDemo = () => {
    const path = registerPreviewText(SAMPLE_NAME, SAMPLE_MD);
    void openPath(path);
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
          {isEmptyAll && isTauri ? (
            <>
              <IconOpenFile size={22} />
              <div className="lib-empty-title">还没有文档</div>
              <div className="lib-empty-desc">点击工具栏的「打开」选择本地文件，或把文件拖进窗口。Quire 只读、离线、不改原件。</div>
            </>
          ) : isEmptyAll ? (
            <>
              <IconOpenFile size={22} />
              <div className="lib-empty-title">书库还是空的</div>
              <div className="lib-empty-desc">浏览器预览可以直接打开示例 Markdown，检查排版、纸感与大纲。</div>
              <button type="button" className="btn btn-primary" onClick={openDemo}>打开示例文档</button>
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