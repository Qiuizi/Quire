import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Shared M2 confirmation dialog. Default focus is ALWAYS on 「取消」 (overwrite/irreversible guards). */
export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "覆盖",
  cancelLabel = "取消",
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onCancel]);

  if (!open) return null;
  return createPortal(
    <div className="m2-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="m2-modal glass" role="alertdialog" aria-modal="true" aria-labelledby="m2-confirm-title">
        <h2 id="m2-confirm-title" className="m2-modal-title">{title}</h2>
        <p className="m2-modal-desc">{description}</p>
        <div className="m2-modal-actions">
          <button ref={cancelRef} type="button" className="m2-btn" onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className={`m2-btn ${danger ? "danger-solid" : "primary"}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}