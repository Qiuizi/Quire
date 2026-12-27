import type { AppErrorPayload } from "../services/contract";
import { ERROR_UI, detailsView, errorTitle, isEncryptedReason } from "../services/errors";
import { IconAlert } from "../components/icons";

interface Actions {
  retry: () => void;
  home: () => void;
  relocate: () => void;
  openTabs: () => void;
  reveal: () => void;
}

/** Inline canvas empty state for typed errors (no illustration, 20px icon + title + one sentence + buttons). */
export default function CanvasErrorView({
  error,
  actions,
}: {
  error: AppErrorPayload;
  actions: Actions;
}) {
  if (error.code === "RENDER_CANCELLED") return null;
  const ui = ERROR_UI[error.code] ?? ERROR_UI.IO_ERROR;
  const info = detailsView(error);
  const encrypted = error.code === "UNSUPPORTED_FORMAT" && isEncryptedReason(error);
  const title = errorTitle(error);
  let desc: string = ui.description;
  if (error.code === "FILE_TOO_LARGE") desc = `该文件超过 ${info.limitMiB ?? 512} MiB 的打开上限。`;
  if (encrypted) desc = "当前版本暂不支持打开需要密码的 PDF。";

  const buttons: Array<{ label: string; primary?: boolean; onClick: () => void }> = [];
  switch (error.code) {
    case "FILE_TOO_LARGE":
    case "UNSUPPORTED_FORMAT":
      buttons.push({ label: "返回书库", primary: true, onClick: actions.home });
      buttons.push({ label: "在文件夹中显示", onClick: actions.reveal });
      break;
    case "PARSE_FAILED":
      buttons.push({ label: "重试", primary: true, onClick: actions.retry });
      buttons.push({ label: "返回书库", onClick: actions.home });
      break;
    case "RENDER_TIMEOUT":
      buttons.push({ label: "重试此页", primary: true, onClick: actions.retry });
      break;
    case "BUDGET_EXCEEDED":
      buttons.push({ label: "查看已打开标签", onClick: actions.openTabs });
      buttons.push({ label: "重试", primary: true, onClick: actions.retry });
      break;
    case "SNAPSHOT_GONE":
      buttons.push({ label: "重新打开", primary: true, onClick: actions.retry });
      buttons.push({ label: "返回书库", onClick: actions.home });
      break;
    case "IO_ERROR":
      buttons.push({ label: "重试", primary: true, onClick: actions.retry });
      buttons.push({ label: "重新定位文件", onClick: actions.relocate });
      buttons.push({ label: "返回书库", onClick: actions.home });
      break;
    case "ENCODING_ERROR":
      buttons.push({ label: "重试", primary: true, onClick: actions.retry });
      buttons.push({ label: "返回书库", onClick: actions.home });
      break;
    case "INVALID_ARGUMENT":
      buttons.push({ label: "重试", primary: true, onClick: actions.retry });
      break;
    default:
      break;
  }
  const showDetails =
    (info.limitMiB != null || info.pinnedMiB != null || info.budgetMiB != null) && !encrypted;

  return (
    <div className="canvas-error" role="alert">
      <IconAlert size={20} />
      <div className="canvas-error-title">{title}</div>
      {desc ? <div className="canvas-error-desc">{desc}</div> : null}
      {buttons.length > 0 ? (
        <div className="canvas-error-actions">
          {buttons.map((b) => (
            <button
              key={b.label}
              type="button"
              className={`btn btn-sm${b.primary ? " btn-primary" : ""}`}
              onClick={b.onClick}
            >
              {b.label}
            </button>
          ))}
        </div>
      ) : null}
      {showDetails ? (
        <details className="canvas-error-details">
          <summary>详情</summary>
          {info.limitMiB != null ? <div>打开上限：{info.limitMiB} MiB</div> : null}
          {info.pinnedMiB != null ? <div>已固定快照：{info.pinnedMiB} MiB</div> : null}
          {info.budgetMiB != null ? <div>内存预算：{info.budgetMiB} MiB</div> : null}
        </details>
      ) : null}
    </div>
  );
}