import type { DraftM2 } from "../../services/contractM2";

export function errorReason(e: unknown): string | null {
  if (e && typeof e === "object") {
    const r = e as Record<string, unknown>;
    const d = r.details as Record<string, unknown> | undefined;
    if (d && typeof d.reason === "string") return d.reason;
    if (typeof r.reason === "string") return r.reason;
  }
  return null;
}

export function isInvalidDocKeyError(e: unknown): boolean {
  if (errorReason(e) !== "invalidDocKey") return false;
  return true;
}

export interface CodeDraftApi {
  draftPut(docKey: string, content: string, baseFingerprint: string): Promise<unknown>;
  draftGet(docKey: string): Promise<DraftM2 | null>;
  draftDelete(docKey: string): Promise<void>;
}

/** 草稿只写应用数据目录，必须以 docKey 为键；invalidDocKey 仅记本地日志，不影响保存。 */
export async function putCodeDraft(api: CodeDraftApi, docKey: string, content: string, baseFingerprint: string): Promise<void> {
  if (!docKey) return;
  try {
    await api.draftPut(docKey, content, baseFingerprint);
  } catch (e) {
    if (isInvalidDocKeyError(e)) console.warn("[quire] code draft disabled: invalidDocKey");
  }
}

export async function getCodeDraft(api: CodeDraftApi, docKey: string): Promise<DraftM2 | null> {
  if (!docKey) return null;
  try {
    return await api.draftGet(docKey);
  } catch (e) {
    if (isInvalidDocKeyError(e)) console.warn("[quire] code draft unavailable: invalidDocKey");
    return null;
  }
}

export async function deleteCodeDraft(api: CodeDraftApi, docKey: string): Promise<void> {
  if (!docKey) return;
  try {
    await api.draftDelete(docKey);
  } catch (e) {
    if (isInvalidDocKeyError(e)) console.warn("[quire] code draft delete skipped: invalidDocKey");
  }
}
