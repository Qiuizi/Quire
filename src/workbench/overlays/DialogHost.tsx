import { useEffect } from "react";
import { dismissDialog, useNotifications } from "../../stores/notificationStore";

export default function DialogHost() {
  const { dialogs } = useNotifications();
  const dialog = dialogs[0] ?? null;

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismissDialog(dialog.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog]);

  if (!dialog) return null;
  return (
    <div className="wb-modal-backdrop">
      <div className="wb-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`dlg-${dialog.id}`}>
        <h2 id={`dlg-${dialog.id}`} className="wb-dialog-title">{dialog.title}</h2>
        <p className="wb-dialog-desc">{dialog.description}</p>
        <div className="wb-dialog-actions">
          {dialog.buttons.map((b) => (
            <button
              key={b.label}
              type="button"
              className={`btn btn-sm${b.primary ? " btn-primary" : ""}`}
              onClick={() => {
                dismissDialog(dialog.id);
                b.onClick?.();
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}