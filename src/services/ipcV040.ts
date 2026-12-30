import { invoke } from "@tauri-apps/api/core";
import type { CreateDocumentResult, NewDocKind } from "./contractV040";

export const ipcV040 = {
  documentCreate(kind: NewDocKind, templateId: string | null, targetPath: string): Promise<CreateDocumentResult> {
    return invoke<CreateDocumentResult>("document_create", { kind, templateId, targetPath });
  },
};
