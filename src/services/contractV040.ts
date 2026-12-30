export type NewDocKind = "markdown" | "text" | "docx" | "xlsx" | "csv";
export interface CreateDocumentResult { path: string; kind: string; fingerprint: string; }
export const NEW_DOC_TYPES: Array<{ kind: NewDocKind; label: string; ext: string; templates: Array<{ id: string; label: string }> }> = [
  { kind: "markdown", label: "Markdown", ext: ".md", templates: [{ id: "blank", label: "空白" }, { id: "readingNotes", label: "读书笔记" }, { id: "meetingNotes", label: "会议纪要" }] },
  { kind: "text", label: "纯文本", ext: ".txt", templates: [{ id: "blank", label: "空白" }] },
  { kind: "docx", label: "DOCX", ext: ".docx", templates: [{ id: "blank", label: "空白" }, { id: "readingNotes", label: "读书笔记" }, { id: "meetingNotes", label: "会议纪要" }] },
  { kind: "xlsx", label: "XLSX", ext: ".xlsx", templates: [{ id: "blank", label: "空白" }] },
  { kind: "csv", label: "CSV", ext: ".csv", templates: [{ id: "blank", label: "空白" }] },
];
export function defaultFileName(kind: NewDocKind): string {
  return `未命名文档${NEW_DOC_TYPES.find((t) => t.kind === kind)?.ext ?? ""}`;
}
export function numberedPath(path: string, n: number): string {
  if (n <= 1) return path;
  const m = path.match(/^(.*?)(\.[^./\\]+)$/);
  return m ? `${m[1]} (${n})${m[2]}` : `${path} (${n})`;
}
export function filtersForKind(kind: NewDocKind): Array<{ name: string; extensions: string[] }> {
  const t = NEW_DOC_TYPES.find((x) => x.kind === kind)!;
  return [{ name: t.label, extensions: [t.ext.slice(1)] }];
}
export function describeNewDocError(e: unknown): { message: string; reason?: string } {
  const err = e as { code?: string; details?: { reason?: string }; message?: string };
  if (err?.code === "TARGET_EXISTS") return { message: "已有同名文件" };
  if (err?.code === "INVALID_ARGUMENT" && err.details?.reason === "extensionMismatch") return { message: "扩展名与类型不符", reason: "extensionMismatch" };
  if (err?.code === "INVALID_ARGUMENT" && err.details?.reason === "unknownTemplate") return { message: "模板不可用", reason: "unknownTemplate" };
  if (err?.code === "SAVE_FAILED") return { message: "保存失败，可重试" };
  if (err?.code === "DISK_FULL") return { message: "磁盘空间不足，可重试" };
  return { message: "创建失败，可重试" };
}
