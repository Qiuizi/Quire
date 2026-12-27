import {
  IconClose,
  IconGrid,
  IconList,
  IconOpenFile,
  IconSearch,
  IconSettings,
  IconSidebar,
} from "../../components/icons";
import { pickFiles } from "../../services/system";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import {
  setLibraryQuery,
  setLibrarySort,
  setLibraryViewMode,
  useLibrary,
  type LibrarySort,
} from "../../stores/libraryStore";
import { openPath } from "../../stores/workspaceStore";
import { ToolbarBtn, ToolbarSep } from "./ToolbarBits";

export default function LibraryToolbar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const layout = useLayout();
  const lib = useLibrary();

  const openFiles = async () => {
    const paths = await pickFiles();
    for (const p of paths) await openPath(p);
  };

  return (
    <>
      <ToolbarBtn
        active={layout.leftOpen}
        title={layout.leftOpen ? "收起导航" : "展开导航"}
        onClick={toggleLeft}
      >
        <IconSidebar size={15} />
      </ToolbarBtn>
      <span className="wb-tb-title">书库</span>
      <div className="wb-lib-search">
        <IconSearch size={14} />
        <input
          className="wb-lib-search-input"
          placeholder="搜索文档名称或文件夹…"
          value={lib.query}
          onChange={(e) => setLibraryQuery(e.target.value)}
        />
        {lib.query ? (
          <button type="button" className="wb-lib-search-clear" aria-label="清除搜索" onClick={() => setLibraryQuery("")}>
            <IconClose size={11} />
          </button>
        ) : null}
      </div>
      <div className="wb-tb-spacer" />
      <ToolbarBtn
        active={lib.viewMode === "grid"}
        title="网格视图"
        onClick={() => setLibraryViewMode("grid")}
      >
        <IconGrid size={15} />
      </ToolbarBtn>
      <ToolbarBtn
        active={lib.viewMode === "list"}
        title="列表视图"
        onClick={() => setLibraryViewMode("list")}
      >
        <IconList size={15} />
      </ToolbarBtn>
      <ToolbarSep />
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
      <ToolbarSep />
      <button type="button" className="wb-tb-primary" title="打开文件" onClick={() => void openFiles()}>
        <IconOpenFile size={15} />
        <span>打开</span>
      </button>
      <ToolbarBtn title="设置" onClick={onOpenSettings}>
        <IconSettings size={15} />
      </ToolbarBtn>
    </>
  );
}