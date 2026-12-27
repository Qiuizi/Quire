import { dismissToast, runToastAction, useNotifications } from "../../stores/notificationStore";
import { IconClose } from "../../components/icons";

export default function ToastHost() {
  const { toasts } = useNotifications();
  if (toasts.length === 0) return null;
  return (
    <div className="wb-toasts" role="region" aria-live="polite" aria-label="通知">
      {toasts.map((t) => (
        <div key={t.id} className="wb-toast" role="status">
          <span className="wb-toast-msg">{t.message}</span>
          {t.actionLabel ? (
            <button type="button" className="wb-toast-action" onClick={() => runToastAction(t.id)}>
              {t.actionLabel}
            </button>
          ) : null}
          <button type="button" className="wb-toast-close" aria-label="关闭提示" onClick={() => dismissToast(t.id)}>
            <IconClose size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}