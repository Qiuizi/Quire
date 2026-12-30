import { invoke } from "@tauri-apps/api/core";
import type { CreateDocumentResult, NewDocKind, ImageInfo, ImageSiblings, XlsxViewInfo } from "./contractV040";
import type { MarkdownExportResult, MarkdownImageMode } from "../export/markdownExport";
import type { OpenedDocument } from "./contract";

export const ipcV040 = {
  documentCreate(kind: NewDocKind, templateId: string | null, targetPath: string): Promise<CreateDocumentResult> {
    return invoke<CreateDocumentResult>("document_create", { kind, templateId, targetPath });
  },
  imageInfo(docId: number, rev: number): Promise<ImageInfo> { return invoke<ImageInfo>("image_info", { docId, rev }); },
  imageListSiblings(docId: number, rev: number, sort: "natural"|"name"|"mtime" = "natural"): Promise<ImageSiblings> { return invoke<ImageSiblings>("image_list_siblings", { docId, rev, sort }); },
  imageOpenSibling(path: string, tabId: string): Promise<OpenedDocument> { return invoke<OpenedDocument>("image_open_sibling", { path, tabId }); },
  imageSiblingThumb(path: string): Promise<number[]> { return invoke<number[]>("image_sibling_thumb", { path }); },
  imagePathThumb(path: string, size = 256): Promise<number[]> { return invoke<number[]>("image_path_thumb", { path, size }); },
  documentExportMarkdown(docId: number, rev: number, targetPath: string, overwriteExisting: boolean, imageMode: MarkdownImageMode, includeAnnotations: boolean, requestId?: string): Promise<MarkdownExportResult> { return invoke<MarkdownExportResult>("document_export_markdown", { docId, rev, targetPath, overwriteExisting, imageMode, includeAnnotations, requestId }); },
  cancelMarkdownExport(requestId: string): Promise<{ cancelled: boolean }> { return invoke<{ cancelled: boolean }>("document_export_markdown_cancel", { requestId }); },
  revealInFolder(path: string): Promise<{ revealed: boolean }> { return invoke<{ revealed: boolean }>("reveal_in_folder", { path }); },
  xlsxGetView(docId: number, rev: number, sheetIndex: number): Promise<XlsxViewInfo> { return invoke<XlsxViewInfo>("xlsx_get_view", { docId, rev, sheetIndex }); },
};





