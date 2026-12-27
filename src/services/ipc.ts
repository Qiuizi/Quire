import { invoke } from "@tauri-apps/api/core";
import type {
  AppErrorPayload,
  DecodedText,
  DocumentKind,
  DocumentMeta,
  MemoryStats,
  OpenedDocument,
  Outline,
  PageTextLayer,
} from "./contract";
import { isTauri } from "./env";
import { makeError } from "./errors";
import { getPreviewDocById, getPreviewDocByPath, previewDecode } from "./preview";

/* The 8 M1 document/rendering commands — the only invoke() call sites for reading. */
export const ipc = {
  openDocument: (path: string, tabId: string): Promise<OpenedDocument> => {
    if (!isTauri) return Promise.resolve(previewOpen(path, tabId));
    return invoke<OpenedDocument>("open_document", { path, tabId });
  },
  releaseDocument: (docId: number, rev: number, tabId: string): Promise<void> => {
    if (!isTauri) return Promise.resolve();
    return invoke<void>("release_document", { docId, rev, tabId });
  },
  getDocumentMeta: (docId: number, rev: number): Promise<DocumentMeta> => {
    if (!isTauri) return Promise.resolve(previewMeta(docId));
    return invoke<DocumentMeta>("get_document_meta", { docId, rev });
  },
  getPdfOutline: (docId: number, rev: number): Promise<Outline> => {
    if (!isTauri) return Promise.resolve({ items: [], warnings: [] });
    return invoke<Outline>("get_pdf_outline", { docId, rev });
  },
  getPdfPageText: (docId: number, rev: number, page: number): Promise<PageTextLayer> => {
    if (!isTauri) {
      return Promise.resolve({
        page,
        spans: [],
        plainText: "",
        source: "LopdfFallback",
        hadUnmappedGlyphs: false,
      });
    }
    return invoke<PageTextLayer>("get_pdf_page_text", { docId, rev, page });
  },
  cancelRenderGeneration: (tabId: string, docId: number, generation: number): Promise<void> => {
    if (!isTauri) return Promise.resolve();
    return invoke<void>("cancel_render_generation", { tabId, docId, generation });
  },
  decodeTextDocument: (docId: number, rev: number): Promise<DecodedText> => {
    if (!isTauri) {
      const rec = getPreviewDocById(docId);
      if (!rec) return Promise.reject(makeError("SNAPSHOT_GONE", ""));
      return previewDecode(rec);
    }
    return invoke<DecodedText>("decode_text_document", { docId, rev });
  },
  getMemoryStats: (): Promise<MemoryStats> => {
    if (!isTauri) {
      return Promise.resolve({
        snapshotBytes: 0,
        snapshotPinnedBytes: 0,
        bitmapCacheBytes: 0,
        inflightRenderBytes: 0,
        queuedJobs: 0,
        renderThreads: 0,
        hayroSessionRebuilds: 0,
      });
    }
    return invoke<MemoryStats>("get_memory_stats");
  },
};

function previewMeta(docId: number): DocumentMeta {
  const rec = getPreviewDocById(docId);
  if (!rec) throw makeError("SNAPSHOT_GONE", "");
  return metaFor(rec.kind, rec.name, rec.size);
}

function metaFor(kind: DocumentKind, name: string, size: number): DocumentMeta {
  if (kind === "pdf") {
    return {
      pdf: {
        pageCount: 1,
        pages: [{ widthPt: 595.28, heightPt: 841.89, rotation: 0 }],
        encrypted: false,
        pdfVersion: "browser-preview",
        engine: "hayro-lopdf",
      },
    };
  }
  if (kind === "markdown" || kind === "text") {
    return { text: { encoding: "UTF-8", lineCount: 0 } };
  }
  return { basic: { name, sizeBytes: size } };
}

function previewOpen(path: string, _tabId: string): OpenedDocument {
  const rec = getPreviewDocByPath(path);
  if (!rec) throw makeError("INVALID_ARGUMENT", "浏览器预览只能打开通过按钮或拖放选择的文件");
  return {
    docId: rec.id,
    rev: 1,
    kind: rec.kind,
    sizeBytes: rec.size,
    meta: metaFor(rec.kind, rec.name, rec.size),
    ...(rec.kind === "pdf" ? { engine: "hayro-lopdf" as const } : {}),
    rawUrl: rec.path,
  };
}

/** Parse a protocol error body into AppErrorPayload-compatible shape. */
export async function readErrorBody(res: Response): Promise<AppErrorPayload> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* non-JSON */
  }
  if (payload && typeof payload === "object" && "code" in payload) return payload as AppErrorPayload;
  const status = res.status;
  const code =
    status === 404 ? "SNAPSHOT_GONE" :
    status === 409 ? "RENDER_CANCELLED" :
    status === 504 ? "RENDER_TIMEOUT" :
    status === 507 ? "BUDGET_EXCEEDED" :
    status === 413 ? "FILE_TOO_LARGE" :
    status === 422 ? "PARSE_FAILED" :
    status === 400 ? "INVALID_ARGUMENT" : "IO_ERROR";
  return makeError(code, "", { httpStatus: status });
}