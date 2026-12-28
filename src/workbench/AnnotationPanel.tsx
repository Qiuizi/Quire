import { toggleInspectorTab } from "../stores/layoutStore";
import { IconNote } from "../components/icons";

/**
 * M2: the left drawer no longer shows a second copy of the annotation list.
 * It is a compact entry point that opens the right inspector on "批注与摘录".
 */
export default function AnnotationPanel() {
  return (
    <div className="wb-ann-entry">
      <span className="wb-ann-entry-icon" aria-hidden="true">
        <IconNote size={20} />
      </span>
      <p className="wb-ann-entry-title">批注与摘录在右侧检查器</p>
      <p className="wb-ann-entry-desc">颜色筛选、仅看笔记、按页分组与导出 Markdown 都在「批注与摘录」面板中完成。</p>
      <button type="button" className="wb-ann-entry-btn" onClick={() => toggleInspectorTab("annotations")}>
        打开批注与摘录
      </button>
    </div>
  );
}