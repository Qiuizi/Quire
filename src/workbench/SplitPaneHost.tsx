import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import UnfocusedPaneCapsule from "./overlays/UnfocusedPaneCapsule";
import { clampRatio, focusPane, getSplitWorkspace, setSplitSyncScroll, swapSplitPanes, useSplitWorkspace } from "../stores/splitWorkspaceStore";
import { closeSplit, setSplitLeftPercent, toggleSyncScroll, useSplit } from "../stores/splitStore";

/**
 * Slot 4 two-pane host: one shared Row 2, 2px accent line on focused pane,
 * 4px drag handle (8px hit area), proportional sync scroll, 28px unfocused capsule.
 */
export default function SplitPaneHost({ primary, secondary }: { primary: ReactNode; secondary: ReactNode }) {
  const split = useSplit();
  const sw = useSplitWorkspace();
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const leftPercent = Math.round(clampRatio(split.leftPercent / 100) * 100);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F6" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        focusPane(sw.focusedPane === "primary" ? "secondary" : "primary");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sw.focusedPane]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const minPct = (360 / rect.width) * 100;
    const maxPct = 100 - minPct;
    const raw = ((e.clientX - rect.left) / rect.width) * 100;
    setSplitLeftPercent(Math.min(Math.max(raw, Math.max(minPct, 20)), Math.min(maxPct, 80)));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  const onSwap = () => {
    if (sw.secondary) swapSplitPanes();
    setSplitLeftPercent(100 - leftPercent);
  };
  const onToggleSync = () => {
    toggleSyncScroll();
    setSplitSyncScroll(!getSplitWorkspace().syncScroll);
  };

  return (
    <div className="m2-split m3-split-host" ref={rootRef} data-focused={sw.focusedPane}>
      <div
        className={`m2-split-pane is-primary${sw.focusedPane === "primary" ? " is-focused" : ""}`}
        style={{ flexBasis: `${leftPercent}%` }}
        onPointerDown={() => focusPane("primary")}
        onFocusCapture={() => focusPane("primary")}
      >
        {primary}
        {sw.focusedPane !== "primary" ? (
          <UnfocusedPaneCapsule syncScroll={split.syncScroll} onToggleSyncScroll={onToggleSync} onSwap={onSwap} onCloseSplit={closeSplit} />
        ) : null}
      </div>
      <div
        className="m2-split-handle m3-split-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整分屏比例"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        <span className="m2-split-handle-line" />
      </div>
      <div
        className={`m2-split-pane is-secondary${sw.focusedPane === "secondary" ? " is-focused" : ""}`}
        style={{ flexBasis: `${100 - leftPercent}%` }}
        onPointerDown={() => focusPane("secondary")}
        onFocusCapture={() => focusPane("secondary")}
      >
        {secondary}
        {sw.focusedPane !== "secondary" ? (
          <UnfocusedPaneCapsule syncScroll={split.syncScroll} onToggleSyncScroll={onToggleSync} onSwap={onSwap} onCloseSplit={closeSplit} />
        ) : null}
      </div>
    </div>
  );
}