import { useState } from "react";
import ConfirmDialog from "./ConfirmDialog";

export interface EditConfirmBarProps {
  countLabel: string;
  saveLabel: string;
  saveTitle?: string;
  onSaveAs: () => void | Promise<unknown>;
  overwriteLabel?: string;
  onOverwrite: () => void | Promise<unknown>;
  overwriteAllowed: boolean;
  overwriteDisabledReason?: string;
  overwriteTitle: string;
  overwriteDescription: string;
  onDiscard: () => void | Promise<unknown>;
  saving?: boolean;
}

/**
 * Shared bottom floating glass confirm bar (PDF page ops + XLSX cell editing).
 * Height 44px, bottom 20px; main action → save as new file; overwrite requires a second confirm
 * whose default focus is 「取消」.
 */
export default function EditConfirmBar({
  countLabel,
  saveLabel,
  saveTitle,
  onSaveAs,
  overwriteLabel = "覆盖原文件",
  onOverwrite,
  overwriteAllowed,
  overwriteDisabledReason,
  overwriteTitle,
  overwriteDescription,
  onDiscard,
  saving = false,
}: EditConfirmBarProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <>
      <div className="m2-confirm-bar glass" role="region" aria-label="未保存修改操作">
        <span className="m2-confirm-count">{countLabel}</span>
        <span className="m2-confirm-sep" aria-hidden="true" />
        <button
          type="button"
          className="m2-confirm-primary"
          title={saveTitle}
          disabled={saving}
          onClick={() => void onSaveAs()}
        >
          {saving ? "保存中…" : saveLabel}
        </button>
        <button
          type="button"
          className="m2-confirm-secondary"
          disabled={!overwriteAllowed || saving}
          title={overwriteAllowed ? overwriteLabel : overwriteDisabledReason || "当前文件不可覆盖原件"}
          onClick={() => setConfirmOpen(true)}
        >
          {overwriteLabel}
        </button>
        <button type="button" className="m2-confirm-text" disabled={saving} onClick={onDiscard}>放弃</button>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        title={overwriteTitle}
        description={overwriteDescription}
        confirmLabel={overwriteLabel === "覆盖原文件" ? "覆盖" : overwriteLabel}
        danger
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          void onOverwrite();
        }}
      />
    </>
  );
}