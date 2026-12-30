//! M2 IPC wrappers — the ONLY place that invokes M2 Tauri commands.
//! Command names and argument keys (camelCase, Tauri default) mirror
//! docs/m2/quire-m2-backend-plan.md §6 and the registered Rust commands 1:1.

import { invoke } from "@tauri-apps/api/core";
import type {
  AnnotationDeleteResult,
  AnnotationExportResult,
  BackendAnnotation,
  BackendAnnotationInput,
  DocumentIdentity,
  DocumentOutlineM2,
  DocumentSearchResultM2,
  IndexStatusM2,
  LibrarySearchResultM2,
  SearchScope,
} from "./contractM2";
import type { DocumentHitM2 } from "./contractM2";

export const ipcM2 = {
  /* ------------------------------ T1: store ------------------------------ */
  documentResolve(docId: number, rev: number): Promise<DocumentIdentity> {
    return invoke<DocumentIdentity>("document_resolve", { docId, rev });
  },
  annotationsList(docKey: string): Promise<BackendAnnotation[]> {
    return invoke<BackendAnnotation[]>("annotations_list", { docKey });
  },
  annotationsPut(docKey: string, annotation: BackendAnnotationInput): Promise<BackendAnnotation> {
    return invoke<BackendAnnotation>("annotations_put", { docKey, annotation });
  },
  annotationsDelete(docKey: string, id: string): Promise<AnnotationDeleteResult> {
    return invoke<AnnotationDeleteResult>("annotations_delete", { docKey, id });
  },
  annotationsRestore(docKey: string, id: string): Promise<BackendAnnotation> {
    return invoke<BackendAnnotation>("annotations_restore", { docKey, id });
  },
  annotationsExportMarkdown(
    docKey: string,
    ids: string[] | null,
    targetPath: string,
    filtered?: boolean,
    overwriteExisting?: boolean,
  ): Promise<AnnotationExportResult> {
    return invoke<AnnotationExportResult>("annotations_export_markdown", {
      docKey,
      ids,
      targetPath,
      filtered,
      overwriteExisting,
    });
  },

  /* ------------------------------ T2: search ------------------------------ */
  librarySearch(
    query: string,
    scope: SearchScope,
    limit: number,
    requestId: string,
  ): Promise<LibrarySearchResultM2> {
    return invoke<LibrarySearchResultM2>("library_search", { query, scope, limit, requestId });
  },
  librarySearchCancel(requestId: string): Promise<boolean> {
    return invoke<boolean>("library_search_cancel", { requestId });
  },
  libraryIndexStatus(): Promise<IndexStatusM2> {
    return invoke<IndexStatusM2>("library_index_status");
  },
  libraryIndexRebuild(): Promise<{ queued: boolean }> {
    return invoke<{ queued: boolean }>("library_index_rebuild");
  },
  libraryRecent(limit: number): Promise<DocumentHitM2[]> {
    return invoke<DocumentHitM2[]>("library_recent", { limit });
  },
  documentSearch(
    docId: number,
    rev: number,
    query: string,
    caseSensitive: boolean,
    wholeWord: boolean,
    limit: number,
  ): Promise<DocumentSearchResultM2> {
    return invoke<DocumentSearchResultM2>("document_search", {
      docId,
      rev,
      query,
      caseSensitive,
      wholeWord,
      limit,
    });
  },

  /* ------------------------------ T3: outline ------------------------------ */
  getDocumentOutline(docId: number, rev: number): Promise<DocumentOutlineM2> {
    return invoke<DocumentOutlineM2>("get_document_outline", { docId, rev });
  },

  /* ------------------------------ T4: editing ------------------------------ */
  readTextForEdit(docId: number, rev: number): Promise<import("./contractM2").TextForEditM2> {
    return invoke<import("./contractM2").TextForEditM2>("read_text_for_edit", { docId, rev });
  },
  saveTextDocument(
    docId: number,
    rev: number,
    content: string,
    expectedFingerprint: string,
    opts?: { encoding?: string; newline?: string; mode?: "normal" | "overwriteAfterConflict" },
  ): Promise<import("./contractM2").SaveResultM2> {
    return invoke<import("./contractM2").SaveResultM2>("save_text_document", {
      docId,
      rev,
      content,
      encoding: opts?.encoding,
      newline: opts?.newline,
      expectedFingerprint,
      mode: opts?.mode,
    });
  },
  saveTextDocumentAs(
    docId: number,
    rev: number,
    targetPath: string,
    content: string,
    opts?: { encoding?: string; newline?: string; overwriteExisting?: boolean },
  ): Promise<import("./contractM2").SaveAsResultM2> {
    return invoke<import("./contractM2").SaveAsResultM2>("save_text_document_as", {
      docId,
      rev,
      targetPath,
      content,
      encoding: opts?.encoding,
      newline: opts?.newline,
      overwriteExisting: opts?.overwriteExisting,
    });
  },
  draftPut(docKey: string, content: string, baseFingerprint: string): Promise<{ updatedAt: string }> {
    return invoke<{ updatedAt: string }>("draft_put", { docKey, content, baseFingerprint });
  },
  draftGet(docKey: string): Promise<import("./contractM2").DraftM2 | null> {
    return invoke<import("./contractM2").DraftM2 | null>("draft_get", { docKey });
  },
  draftDelete(docKey: string): Promise<void> {
    return invoke<void>("draft_delete", { docKey });
  },
  draftResidueCleanup(): Promise<import("./contractM2").DraftResidueReport> {
    return invoke<import("./contractM2").DraftResidueReport>("draft_residue_cleanup", {});
  },
  watchDocument(docId: number, rev: number): Promise<void> {
    return invoke<void>("watch_document", { docId, rev });
  },
  unwatchDocument(docId: number, rev: number): Promise<void> {
    return invoke<void>("unwatch_document", { docId, rev });
  },
  editSettingsGet(): Promise<import("./contractM2").EditSettingsM2> {
    return invoke<import("./contractM2").EditSettingsM2>("edit_settings_get");
  },
  editSettingsSet(autoSaveOriginal: boolean): Promise<import("./contractM2").EditSettingsM2> {
    return invoke<import("./contractM2").EditSettingsM2>("edit_settings_set", { autoSaveOriginal });
  },
  restoreBackup(docId: number, rev: number, expectedFingerprint: string): Promise<{ fingerprint: string; restoredFrom: string }> {
    return invoke<{ fingerprint: string; restoredFrom: string }>("restore_backup", { docId, rev, expectedFingerprint });
  },
  /* ------------------------------ T5: PDF page ops ------------------------------ */
  pdfPermissions(docId: number, rev: number): Promise<import("./contractM2").PdfPermissionsM2> {
    return invoke<import("./contractM2").PdfPermissionsM2>("pdf_permissions", { docId, rev });
  },
  pdfPageOpsExport(
    docId: number,
    rev: number,
    ops: import("./contractM2").PdfPageOpM2[],
    targetPath: string,
    overwriteExisting = false,
  ): Promise<import("./contractM2").PdfOpsResultM2> {
    return invoke<import("./contractM2").PdfOpsResultM2>("pdf_page_ops_export", {
      docId,
      rev,
      ops,
      targetPath,
      overwriteExisting,
    });
  },
  pdfPageOpsOverwrite(
    docId: number,
    rev: number,
    ops: import("./contractM2").PdfPageOpM2[],
    expectedFingerprint: string,
  ): Promise<import("./contractM2").PdfOpsResultM2> {
    return invoke<import("./contractM2").PdfOpsResultM2>("pdf_page_ops_overwrite", {
      docId,
      rev,
      ops,
      expectedFingerprint,
    });
  },
  pdfExtractPages(
    docId: number,
    rev: number,
    pages: number[],
    targetPath: string,
    overwriteExisting = false,
  ): Promise<import("./contractM2").PdfOpsResultM2> {
    return invoke<import("./contractM2").PdfOpsResultM2>("pdf_extract_pages", {
      docId,
      rev,
      pages,
      targetPath,
      overwriteExisting,
    });
  },
  /* ----------------------------- T6: XLSX edit ----------------------------- */
  xlsxEditOpen(docId: number, rev: number): Promise<import("./contractM2").XlsxEditSessionM2> {
    return invoke<import("./contractM2").XlsxEditSessionM2>("xlsx_edit_open", { docId, rev });
  },
  xlsxReadWindow(
    sessionId: string,
    sheetIndex: number,
    rowStart: number,
    rowCount: number,
    colStart: number,
    colCount: number,
  ): Promise<import("./contractM2").XlsxWindowM2> {
    return invoke<import("./contractM2").XlsxWindowM2>("xlsx_read_window", {
      sessionId,
      sheetIndex,
      rowStart,
      rowCount,
      colStart,
      colCount,
    });
  },
  xlsxCellGet(sessionId: string, sheetIndex: number, address: string): Promise<import("./contractM2").XlsxCellM2> {
    return invoke<import("./contractM2").XlsxCellM2>("xlsx_cell_get", { sessionId, sheetIndex, address });
  },
  xlsxApplyPatches(
    sessionId: string,
    patches: import("./contractM2").XlsxPatchM2[],
  ): Promise<import("./contractM2").XlsxPatchResultM2> {
    return invoke<import("./contractM2").XlsxPatchResultM2>("xlsx_apply_patches", { sessionId, patches });
  },
  xlsxRecalculate(sessionId: string, sheetIndexes?: number[] | null, requestId?: string | null): Promise<import("./contractM2").XlsxRecalcResult> {
    return invoke<import("./contractM2").XlsxRecalcResult>("xlsx_recalculate", { sessionId, sheetIndexes: sheetIndexes ?? null, requestId: requestId ?? null });
  },
  xlsxRecalculateCancel(requestId: string): Promise<{ cancelled: boolean }> {
    return invoke<{ cancelled: boolean }>("xlsx_recalculate_cancel", { requestId });
  },
  xlsxRecalcErrors(sessionId: string, offset = 0, limit = 100): Promise<{ total: number; items: import("./contractM2").XlsxFormulaIssue[] }> {
    return invoke<{ total: number; items: import("./contractM2").XlsxFormulaIssue[] }>("xlsx_recalc_errors", { sessionId, offset, limit });
  },
  xlsxFunctionCatalog(): Promise<import("./contractM2").XlsxFunctionInfo[]> {
    return invoke<import("./contractM2").XlsxFunctionInfo[]>("xlsx_function_catalog", {});
  },
  xlsxSaveAs(
    sessionId: string,
    targetPath: string,
    overwriteExisting = false,
  ): Promise<import("./contractM2").XlsxSaveResultM2> {
    return invoke<import("./contractM2").XlsxSaveResultM2>("xlsx_save_as", {
      sessionId,
      targetPath,
      overwriteExisting,
    });
  },
  xlsxOverwrite(
    sessionId: string,
    expectedFingerprint: string,
    acknowledgeWarnings = false,
  ): Promise<import("./contractM2").XlsxSaveResultM2> {
    return invoke<import("./contractM2").XlsxSaveResultM2>("xlsx_overwrite", {
      sessionId,
      expectedFingerprint,
      acknowledgeWarnings,
    });
  },
  xlsxEditClose(sessionId: string): Promise<void> {
    return invoke<void>("xlsx_edit_close", { sessionId });
  },
};

