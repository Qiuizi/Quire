import {
  IconChevronDown,
  IconGrid,
  IconList,
  IconSearch,
} from "../../components/icons";
import { pickFiles } from "../../services/system";
import {
  setLibrarySort,
  setLibraryViewMode,
  useLibrary,
  type LibrarySort,
} from "../../stores/libraryStore";
import { openPalette } from "../../stores/commandPaletteStore";
import { openPath } from "../../stores/workspaceStore";

export default function LibraryToolbar() {
  const lib = useLibrary();

  const openFiles = async () => {
    const paths = await pickFiles();
    for (const p of paths) await openPath(p);
  };

  return (
    <>
      <button
        type="button"
        className="wb-lib-search wb-lib-search-btn"
        title="搜索文档、全文或命令 (Ctrl+K)"
        aria-label="打开命令面板"
        onClick={() => openPalette()}
      >
        <IconSearch size={14} />
        <span className="wb-lib-search-placeholder">搜索文档、全文或命令…</span>
        <kbd className="wb-lib-kbd" aria-hidden="true">Ctrl K</kbd>
      </button>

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

      <button type="button" className="wb-tb-btn wb-lib-new-btn" title="新建文档 (Ctrl+N)" onClick={() => window.dispatchEvent(new CustomEvent("quire:new-document"))}>新建</button>
      <button type="button" className="wb-tb-primary wb-lib-open-btn" title="打开文件" onClick={() => void openFiles()}>
        <span>+ 打开文件</span>
      </button>
    </>
  );
}
