/** Shared M2 export naming and completion copy (PDF page ops / XLSX edit / annotations export). */

export function baseFileName(path: string): string {
  return path.split(/[\\/]/).pop() || "文档";
}

export function fileStem(path: string): string {
  const name = baseFileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function defaultPdfAdjustedName(path: string): string {
  return `${fileStem(path)}-页面调整.pdf`;
}

export function defaultMarkdownExcerptName(path: string): string {
  return `${fileStem(path)}-摘录.md`;
}

export function defaultXlsxEditedName(path: string): string {
  return `${fileStem(path)}-已编辑.xlsx`;
}

/** Uniform M2 completion toast: action label + new file name (never just a bare count). */
export function exportDoneMessage(action: string, targetPath: string, detail?: string): string {
  const suffix = detail ? `（${detail}）` : "";
  return `${action}：${baseFileName(targetPath)}${suffix}`;
}

/** Map backend PDF page-ops warning codes to user-facing Chinese copy. */
export function pdfOpsWarningText(code: string): string {
  if (code === "outlinesAdjusted") return "书签可能已失效";
  if (code === "signed") return "数字签名已失效";
  if (code === "formsAdjusted") return "表单字段可能已失效";
  if (code === "annotationsAdjusted") return "链接批注可能已失效";
  return code;
}