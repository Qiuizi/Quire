export type MarkdownImageMode = "assets" | "embedded" | "none";
export interface MarkdownExportResult { targetPath: string; assetsDir: string | null; imageCount: number; annotationCount: number; warnings: string[]; }
export function markdownSupportText(kind: string): string {
  switch (kind) {
    case "docx": return "DOCX 导出较完整；文本框、页眉页脚不导出，合并单元格会展开为重复内容。";
    case "html": return "HTML 正文完整导出，脚本与复杂样式会被简化。";
    case "epub": return "EPUB 按章节顺序导出较完整内容。";
    case "xlsx": return "每个工作表一个二级标题加表格，合并单元格展开。";
    case "csv": return "CSV 导出为 Markdown 表格。";
    case "text": return "纯文本按原文导出。";
    case "code": return "代码放入围栏代码块。";
    case "pptx": return "PPTX 只导出文字，每张幻灯片一个二级标题。";
    case "pdf": return "PDF 只导出文本层，不保证排版。";
    case "markdown": return "Markdown 规范化复制。";
    default: return "按可提取正文导出。";
  }
}
export function markdownWarningText(code: string): string {
  switch (code) {
    case "pdfBestEffort": return "PDF 只导出了文本层";
    case "noTextLayer": return "这份 PDF 没有文本层，导出内容为空或很少";
    case "mergedCellsFlattened": return "合并单元格已展开为重复内容";
    case "unsupportedImageFormat": return "部分图片格式无法导出，已跳过";
    default: return code;
  }
}
export function markdownExportErrorText(e: unknown): string {
  const err = e as { code?: string };
  switch (err?.code) {
    case "RENDER_CANCELLED": return "已取消导出";
    case "BUDGET_EXCEEDED": return "文件或图片过大，无法导出";
    case "SNAPSHOT_GONE": return "文档已变化，请重新打开";
    case "TARGET_EXISTS": return "目标文件已存在";
    case "DISK_FULL": return "磁盘空间不足";
    default: return "导出失败";
  }
}
export function defaultMarkdownExportName(path: string): string {
  const base = path.split(/[\\/]/).pop() || "文档";
  const dot = base.lastIndexOf(".");
  return `${dot > 0 ? base.slice(0, dot) : base}-导出.md`;
}
export function assetsDirName(path: string): string { return `${defaultMarkdownExportName(path).replace(/\.md$/i, "")}_assets`; }
