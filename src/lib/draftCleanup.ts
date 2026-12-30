export interface DraftResidueReport {
  migrated: number;
  removed: number;
  skipped: number;
  items: { sourcePath: string; action: "migrated" | "removed" | "skipped" }[];
}

export const DRAFT_RESIDUE_NOTIFIED_KEY = "quire.drafts.residueNotified.v1";

/** N = migrated + removed；N > 0 且未提示过时返回提示数据，否则 null。 */
export function draftResidueNotice(
  report: DraftResidueReport,
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): { count: number; paths: string[]; message: string } | null {
  const count = (report.migrated ?? 0) + (report.removed ?? 0);
  if (count <= 0) return null;
  try {
    if (storage.getItem(DRAFT_RESIDUE_NOTIFIED_KEY) === "1") return null;
    storage.setItem(DRAFT_RESIDUE_NOTIFIED_KEY, "1");
  } catch { /* storage unavailable: still show once this run */ }
  const paths = report.items
    .filter((it) => it.action === "migrated" || it.action === "removed")
    .map((it) => it.sourcePath);
  return { count, paths, message: `已清理 ${count} 个旧版草稿残留` };
}
