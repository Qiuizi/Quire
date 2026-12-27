import { IconWinClose, IconWinMax, IconWinMin } from "../components/icons";
import { windowCtl } from "../services/window";
import { closeAllBestEffort } from "../stores/workspaceStore";

/** Win11-style — □ × buttons (46×36 each): drag region is provided by the parent Row 1. */
export default function WindowControls() {
  const onClose = () => {
    closeAllBestEffort();
    void windowCtl.close().catch(() => undefined);
  };
  return (
    <div className="wb-win-controls" data-tauri-drag-region={false}>
      <button
        type="button"
        className="wb-win-btn"
        aria-label="最小化"
        title="最小化"
        onClick={() => void windowCtl.minimize().catch(() => undefined)}
      >
        <IconWinMin size={14} />
      </button>
      <button
        type="button"
        className="wb-win-btn"
        aria-label="最大化"
        title="最大化 / 还原"
        onClick={() => void windowCtl.toggleMaximize().catch(() => undefined)}
      >
        <IconWinMax size={14} />
      </button>
      <button type="button" className="wb-win-btn wb-win-close" aria-label="关闭" title="关闭" onClick={onClose}>
        <IconWinClose size={14} />
      </button>
    </div>
  );
}