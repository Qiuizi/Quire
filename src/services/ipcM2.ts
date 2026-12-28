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
};