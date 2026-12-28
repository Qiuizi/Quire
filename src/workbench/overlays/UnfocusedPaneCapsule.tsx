/** M3-B unfocused pane top-right 28px liquid-glass capsule: sync scroll / swap / close split. */
export default function UnfocusedPaneCapsule({
  syncScroll, onToggleSyncScroll, onSwap, onCloseSplit,
}: {
  syncScroll: boolean;
  onToggleSyncScroll(): void;
  onSwap(): void;
  onCloseSplit(): void;
}) {
  return (
    <div className="m3-pane-capsule glass" role="toolbar" aria-label="分屏快捷操作">
      <button type="button" className={`m3-capsule-btn${syncScroll ? " is-active" : ""}`} aria-pressed={syncScroll} title={syncScroll ? "关闭同步滚动" : "开启同步滚动"} aria-label="同步滚动" onClick={onToggleSyncScroll}>
        ⇄
      </button>
      <button type="button" className="m3-capsule-btn" title="左右互换" aria-label="左右互换" onClick={onSwap}>
        ⇆
      </button>
      <button type="button" className="m3-capsule-btn" title="关闭分屏" aria-label="关闭分屏" onClick={onCloseSplit}>
        ×
      </button>
    </div>
  );
}