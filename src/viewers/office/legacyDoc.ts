import type { DocumentHandle } from "../adapter";
import { splitPath } from "../../lib/recent";

export interface OfficeLegacyDoc {
  docId: number;
  info: {
    path: string;
    name: string;
    kind: "docx" | "pptx" | "xlsx";
    size: number;
    fingerprint?: string;
  };
  rawUrl: string;
}

export function toLegacyOfficeDoc(handle: DocumentHandle): OfficeLegacyDoc {
  const kind: "docx" | "pptx" | "xlsx" =
    handle.kind === "pptx" ? "pptx" : handle.kind === "xlsx" ? "xlsx" : "docx";
  const name =
    "basic" in handle.meta && handle.meta.basic.name ? handle.meta.basic.name : splitPath(handle.path).name;
  return {
    docId: handle.docId,
    info: {
      path: handle.path,
      name,
      kind,
      size: handle.sizeBytes,
    },
    rawUrl: handle.rawUrl,
  };
}