import { useEffect, useRef } from "react";
import {
  IconChevronDown,
  IconClose,
  IconGrid,
  IconList,
  IconSearch,
} from "../../components/icons";
import { pickFiles } from "../../services/system";
import {
  setLibraryQuery,
  setLibrarySort,
  setLibraryViewMode,
  useLibrary,
  type LibrarySort,
} from "../../stores/libraryStore";
import { openPath } from "../../stores/workspaceStore";

export default function LibraryToolbar() {
  const lib = useLibrary();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openFiles = async () => {
    const paths = await pickFiles();
    for (const p of paths) await openPath(p);
  };

  return (
    <>
      <div className="wb-lib-search">
        <IconSearch size={14} />
        <input
          ref={inputRef}
          className="wb-lib-search-input"
          placeholder="搜索文档名称或文件夹…"
          value={lib.query}
          onChange={(e) => setLibraryQuery(e.target.value)}
        />
        {lib.query ? (
          <button type="button" className="wb-lib-search-clear" aria-label="清除搜索" onClick={() => setLibraryQuery("")}>
            <IconClose size={11} />
          </button>
        ) : (
          <kbd className="wb-lib-kbd" aria-hidden="true">Ctrl K</kbd>
        )}
      </div>

      <span className="wb-lib-sort-wrap">
        <select
          className="wb-lib-sort"
          aria-label="排序方式"
          value={lib.sort}
          onChange={(e) => setLibrarySort(e.target.value as LibrarySort)}
        >
          <option value="recent">按最近打开</option>
          <option value="name">按名称</option>
          <option value="kind">按格式</option>
        </select>
        <span className="wb-lib-sort-caret" aria-hidden="true"><IconChevronDown size={13} /></span>
      </span>

      <div className="wb-seg-pill" role="group" aria-label="书库视图切换">
        <button
          type="button"
          className={lib.viewMode === "grid" ? "is-active" : ""}
          aria-pressed={lib.viewMode === "grid"}
          title="网格视图"
          onClick={() => setLibraryViewMode("grid")}
        >
          <IconGrid size={13} />
          <span>网格</span>
        </button>
        <button
          type="button"
          className={lib.viewMode === "list" ? "is-active" : ""}
          aria-pressed={lib.viewMode === "list"}
          title="列表视图"
          onClick={() => setLibraryViewMode("list")}
        >
          <IconList size={13} />
          <span>列表</span>
        </button>
      </div>

      <div className="wb-tb-spacer" />

      <button type="button" className="wb-tb-primary wb-lib-open-btn" title="打开文件" onClick={() => void openFiles()}>
        <span>+ 打开文件</span>
      </button>
    </>
  );
}