//! M3 IPC wrappers — the ONLY place that invokes M3 Tauri commands and listens to M3 events.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  CodeDetectResult,
  CompanionNote,
  CsvOpenOptions,
  CsvPatch,
  CsvPatchResult,
  CsvSaveResult,
  CsvSession,
  CsvWindow,
  DocxDraft,
  DocxBlocksPage,
  DocxBookmark,
  DocxSectionSetup,
  DocxEditSession,
  DocxPatch,
  DocxPatchResult,
  DocxSaveResult,
  EditLeaseChangedEvent,
  EpubChapter,
  EpubOpenResult,
  LeaseResult,
  LibraryFilter,
  LibraryImportResult,
  LibraryItem,
  LibraryListResult,
  LibraryPreview,
  LibraryTag,
  M3Anchor,
  PdfAnnotationsInspect,
  PdfAnnotWriteResult,
  PrintCapabilities,
  PrintExportPdfResult,
  TaskProgressEvent,
  WorkspaceLayout,
} from "./contractM3";
import type { DocumentOutlineM2 } from "./contractM2";

export const ipcM3 = {
  /* M3-A */
  epubOpen(docId: number, rev: number): Promise<EpubOpenResult> {
    return invoke<EpubOpenResult>("epub_open", { docId, rev });
  },
  epubReadChapter(docId: number, rev: number, spineIndex: number): Promise<EpubChapter> {
    return invoke<EpubChapter>("epub_read_chapter", { docId, rev, spineIndex });
  },
  pdfAnnotationsInspect(docId: number, rev: number): Promise<PdfAnnotationsInspect> {
    return invoke<PdfAnnotationsInspect>("pdf_annotations_inspect", { docId, rev });
  },
  pdfAnnotationsExport(
    docId: number,
    rev: number,
    targetPath: string,
    ids: string[] | null = null,
    overwriteExisting = false,
    requestId?: string,
  ): Promise<PdfAnnotWriteResult> {
    return invoke<PdfAnnotWriteResult>("pdf_annotations_export", {
      docId, rev, targetPath, ids, overwriteExisting, requestId,
    });
  },
  pdfAnnotationsExportCancel(requestId: string): Promise<{ cancelled: boolean }> {
    return invoke<{ cancelled: boolean }>("pdf_annotations_export_cancel", { requestId });
  },

  /* M3-B */
  workspaceLayoutGet(windowLabel = "main"): Promise<WorkspaceLayout | null> {
    return invoke<WorkspaceLayout | null>("workspace_layout_get", { windowLabel });
  },
  workspaceLayoutPut(layout: WorkspaceLayout, windowLabel = "main"): Promise<{ updatedAt: string }> {
    return invoke<{ updatedAt: string }>("workspace_layout_put", { windowLabel, layout });
  },
  companionNoteGet(sourceDocKey: string): Promise<CompanionNote | null> {
    return invoke<CompanionNote | null>("companion_note_get", { sourceDocKey });
  },
  companionNoteBind(sourceDocKey: string, noteDocKey?: string, notePath?: string): Promise<CompanionNote> {
    return invoke<CompanionNote>("companion_note_bind", { sourceDocKey, noteDocKey, notePath });
  },
  companionNoteUnbind(sourceDocKey: string): Promise<{ sourceDocKey: string; unbound: true }> {
    return invoke<{ sourceDocKey: string; unbound: true }>("companion_note_unbind", { sourceDocKey });
  },
  companionNoteCreate(sourceDocKey: string, targetDir: string | null = null): Promise<CompanionNote> {
    return invoke<CompanionNote>("companion_note_create", { sourceDocKey, targetDir });
  },
  editLeaseAcquire(docKey: string, holderId: string, takeover = false): Promise<LeaseResult> {
    return invoke<LeaseResult>("edit_lease_acquire", { docKey, holderId, takeover });
  },
  editLeaseRelease(docKey: string, leaseId: string): Promise<void> {
    return invoke<void>("edit_lease_release", { docKey, leaseId });
  },

  /* M3-C DOCX */
  docxEditOpen(docId: number, rev: number): Promise<DocxEditSession> {
    return invoke<DocxEditSession>("docx_edit_open", { docId, rev });
  },
  docxReadBlocks(sessionId: string, start: number, count: number): Promise<DocxBlocksPage> {
    return invoke<DocxBlocksPage>("docx_read_blocks", { sessionId, start, count });
  },
  docxApplyPatches(sessionId: string, patches: DocxPatch[]): Promise<DocxPatchResult> {
    return invoke<DocxPatchResult>("docx_apply_patches", { sessionId, patches });
  },
  docxSaveAs(sessionId: string, targetPath: string, overwriteExisting = false): Promise<DocxSaveResult> {
    return invoke<DocxSaveResult>("docx_save_as", { sessionId, targetPath, overwriteExisting });
  },
  docxOverwrite(sessionId: string, expectedFingerprint: string, acknowledgeWarnings = false): Promise<DocxSaveResult> {
    return invoke<DocxSaveResult>("docx_overwrite", { sessionId, expectedFingerprint, acknowledgeWarnings });
  },
  docxGetPageSetup(sessionId: string): Promise<{ sections: DocxSectionSetup[] }> {
    return invoke<{ sections: DocxSectionSetup[] }>("docx_get_page_setup", { sessionId });
  },
  docxListBookmarks(sessionId: string): Promise<DocxBookmark[]> {
    return invoke<DocxBookmark[]>("docx_list_bookmarks", { sessionId });
  },
  docxEditClose(sessionId: string): Promise<void> {
    return invoke<void>("docx_edit_close", { sessionId });
  },
  docxDraftPut(sessionId: string): Promise<{ updatedAt: string }> {
    return invoke<{ updatedAt: string }>("docx_draft_put", { sessionId });
  },
  docxDraftGet(docKey: string): Promise<DocxDraft | null> {
    return invoke<DocxDraft | null>("docx_draft_get", { docKey });
  },
  docxDraftDelete(docKey: string): Promise<void> {
    return invoke<void>("docx_draft_delete", { docKey });
  },

  /* M3-C CSV */
  csvOpen(docId: number, rev: number, opts?: CsvOpenOptions): Promise<CsvSession> {
    return invoke<CsvSession>("csv_open", {
      docId, rev,
      delimiter: opts?.delimiter ?? null,
      encoding: opts?.encoding ?? null,
      hasHeader: opts?.hasHeader ?? null,
    });
  },
  csvReadWindow(sessionId: string, rowStart: number, rowCount: number, colStart?: number, colCount?: number): Promise<CsvWindow> {
    return invoke<CsvWindow>("csv_read_window", { sessionId, rowStart, rowCount, colStart, colCount });
  },
  csvApplyPatches(sessionId: string, patches: CsvPatch[]): Promise<CsvPatchResult> {
    return invoke<CsvPatchResult>("csv_apply_patches", { sessionId, patches });
  },
  csvSaveAs(sessionId: string, targetPath: string, overwriteExisting = false): Promise<CsvSaveResult> {
    return invoke<CsvSaveResult>("csv_save_as", { sessionId, targetPath, overwriteExisting });
  },
  csvOverwrite(sessionId: string, expectedFingerprint: string): Promise<CsvSaveResult> {
    return invoke<CsvSaveResult>("csv_overwrite", { sessionId, expectedFingerprint });
  },
  csvClose(sessionId: string): Promise<void> {
    return invoke<void>("csv_close", { sessionId });
  },
  codeDetect(docId: number, rev: number): Promise<CodeDetectResult> {
    return invoke<CodeDetectResult>("code_detect", { docId, rev });
  },

  /* M3-D */
  libraryList(
    filter: LibraryFilter | undefined,
    sort: "lastOpened" | "title" | "starredAt",
    limit: number,
    cursor: string | null = null,
  ): Promise<LibraryListResult> {
    return invoke<LibraryListResult>("library_list", { filter, sort, limit, cursor });
  },
  librarySetStarred(docKey: string, starred: boolean): Promise<LibraryItem> {
    return invoke<LibraryItem>("library_set_starred", { docKey, starred });
  },
  libraryTagsList(): Promise<LibraryTag[]> {
    return invoke<LibraryTag[]>("library_tags_list", {});
  },
  libraryTagsCreate(name: string, color: string | null = null): Promise<LibraryTag> {
    return invoke<LibraryTag>("library_tags_create", { name, color });
  },
  libraryTagsRename(tagId: number, name: string): Promise<LibraryTag> {
    return invoke<LibraryTag>("library_tags_rename", { tagId, name });
  },
  libraryTagsDelete(tagId: number): Promise<{ tagId: number; deleted: true }> {
    return invoke<{ tagId: number; deleted: true }>("library_tags_delete", { tagId });
  },
  libraryDocTagsSet(docKey: string, tagIds: number[]): Promise<{ docKey: string; tags: LibraryTag[] }> {
    return invoke<{ docKey: string; tags: LibraryTag[] }>("library_doc_tags_set", { docKey, tagIds });
  },
  libraryImport(paths: string[], recursive = true): Promise<LibraryImportResult> {
    return invoke<LibraryImportResult>("library_import", { paths, recursive });
  },
  libraryPreview(docKey: string, maxLines = 4): Promise<LibraryPreview> {
    return invoke<LibraryPreview>("library_preview", { docKey, maxLines });
  },
  pendingOpenTake(): Promise<{ requests: import("./contractM3").OpenFileRequest[] }> {
    return invoke<{ requests: import("./contractM3").OpenFileRequest[] }>("pending_open_take", {});
  },
  printCapabilities(): Promise<PrintCapabilities> {
    return invoke<PrintCapabilities>("print_capabilities", {});
  },
  printExportPdf(
    docId: number,
    rev: number,
    targetPath: string,
    overwriteExisting = false,
    options?: import("./contractM3").PdfExportOptions | null,
    requestId?: string | null,
    exportId?: string | null,
  ): Promise<PrintExportPdfResult> {
    return invoke<PrintExportPdfResult>("print_export_pdf", {
      docId, rev, targetPath, overwriteExisting,
      ...(options !== undefined ? { options } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(exportId !== undefined ? { exportId } : {}),
    });
  },
  printExportPrepare(docId: number, rev: number, html?: string | null, sheetIndexes?: number[] | null, requestId?: string | null): Promise<import("./contractM3").PrintExportPrepareResult> {
    return invoke("print_export_prepare", { docId, rev, html: html ?? null, sheetIndexes: sheetIndexes ?? null, requestId: requestId ?? null });
  },
  printExportPreview(exportId: string, options?: import("./contractM3").PdfExportOptions | null, requestId?: string | null): Promise<import("./contractM3").PrintExportPreviewResult> {
    return invoke("print_export_preview", { exportId, options: options ?? null, requestId: requestId ?? null });
  },
  printExportCancel(requestId: string): Promise<{ cancelled: boolean }> {
    return invoke("print_export_cancel", { requestId });
  },
  printExportThumbnails(exportId: string, maxPages?: number | null): Promise<import("./contractM3").PrintThumbnail[]> {
    return invoke("print_export_thumbnails", { exportId, maxPages: maxPages ?? null });
  },
  printExportPrint(exportId: string): Promise<void> {
    return invoke("print_export_print", { exportId });
  },
};

/** Subscribe to PDF export progress. Returns an unlisten function. */
export async function onTaskProgress(cb: (p: TaskProgressEvent) => void): Promise<UnlistenFn> {
  return listen<TaskProgressEvent>("quire://task-progress", (e) => cb(e.payload));
}
export async function onEditLeaseChanged(cb: (p: EditLeaseChangedEvent) => void): Promise<UnlistenFn> {
  return listen<EditLeaseChangedEvent>("quire://edit-lease-changed", (e) => cb(e.payload));
}
export async function onOpenFiles(cb: (requests: import("./contractM3").OpenFileRequest[]) => void): Promise<UnlistenFn> {
  return listen<{ requests: import("./contractM3").OpenFileRequest[] }>("quire://open-files", (e) => cb(e.payload?.requests ?? []));
}

export type { DocumentOutlineM2, M3Anchor };


