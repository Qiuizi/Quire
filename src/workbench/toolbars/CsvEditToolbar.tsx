/** D3 CSV Row 2 edit toolbar: ≤ 12 controls, no row/column insertion or deletion. */
export const CSV_EDIT_TOOLBAR_MAX_CONTROLS = 12;
export const CSV_EDIT_TOOLBAR_CONTROLS = [
  "侧栏开关", "文件名", "分隔符", "编码", "单元格值输入", "撤销", "重做", "另存为", "覆盖原文件", "阅读/编辑", "检查器", "更多",
] as const;

export default function CsvEditToolbar({
  fileName, delimiter, encoding, cellValue, onDelimiter, onEncoding, onCellValue, onCancelCell,
}: {
  fileName: string;
  delimiter: string;
  encoding: string;
  cellValue?: string | null;
  onDelimiter(d: string): void;
  onEncoding(e: string): void;
  onCellValue?(v: string): void;
  onCancelCell?(): void;
}) {
  return (
    <div className="m3-csv-toolbar" data-control-count={CSV_EDIT_TOOLBAR_CONTROLS.length} data-max-controls={CSV_EDIT_TOOLBAR_MAX_CONTROLS}>
      <span className="wb-tb-title">{fileName}</span>
      <select aria-label="分隔符" value={delimiter} onChange={(e) => onDelimiter(e.target.value)}>
        <option value=",">逗号</option><option value=";">分号</option><option value={"\t"}>Tab</option><option value="|">竖线</option>
      </select>
      <select aria-label="编码" value={encoding} onChange={(e) => onEncoding(e.target.value)}>
        <option>UTF-8</option><option>UTF-16LE</option><option>UTF-16BE</option><option>GB18030</option>
      </select>
      {cellValue != null ? (
        <input
          autoFocus
          aria-label="单元格值"
          value={cellValue}
          onChange={(e) => onCellValue?.(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onCancelCell?.(); }}
        />
      ) : null}
    </div>
  );
}