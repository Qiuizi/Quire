//! M3-B split workspace store — single focus-driven Row 2, ratio clamp, narrow-window drawers snapshot.
import { useSyncExternalStore } from "react";
import type { PaneState, WorkspaceLayout } from "../services/contractM3";
import { bumpSelectionFocusEpoch } from "../lib/selectionEcho";

export type PaneId = "primary" | "secondary";
export interface SplitWorkspaceState {
  mode: "single" | "split";
  orientation: "horizontal" | "vertical";
  ratio: number;
  primary: PaneState | null;
  secondary: PaneState | null;
  focusedPane: PaneId;
  syncScroll: boolean;
  narrowDrawersSnapshot: { leftOpen: boolean; rightOpen: boolean } | null;
}

export const MIN_RATIO = 0.2;
export const MAX_RATIO = 0.8;
export const MIN_PANE_WIDTH = 360;
export const SPLIT_MIN_SLOT_WIDTH = 720;

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

/** F6 / click toggle: only two panes, never a third. */
export function nextFocusedPane(focused: PaneId): PaneId {
  return focused === "primary" ? "secondary" : "primary";
}

/** Narrow windows (<1280px) auto collapse drawers on entering split and restore when leaving. */
export function narrowSplitTransition(
  state: Pick<SplitWorkspaceState, "mode" | "narrowDrawersSnapshot">,
  nextMode: "single" | "split",
  windowWidth: number,
  drawers: { leftOpen: boolean; rightOpen: boolean },
): { state: Pick<SplitWorkspaceState, "mode" | "narrowDrawersSnapshot">; drawers: { leftOpen: boolean; rightOpen: boolean } } {
  if (nextMode === "split" && state.mode !== "split" && windowWidth < 1280) {
    return {
      state: { mode: "split", narrowDrawersSnapshot: { ...drawers } },
      drawers: { leftOpen: false, rightOpen: false },
    };
  }
  if (nextMode === "single" && state.mode === "split" && state.narrowDrawersSnapshot) {
    return {
      state: { mode: "single", narrowDrawersSnapshot: null },
      drawers: { ...state.narrowDrawersSnapshot },
    };
  }
  return { state: { mode: nextMode, narrowDrawersSnapshot: state.narrowDrawersSnapshot }, drawers };
}

export function toWorkspaceLayout(s: SplitWorkspaceState): WorkspaceLayout {
  return { mode: s.mode, orientation: s.orientation, ratio: clampRatio(s.ratio), primary: s.primary, secondary: s.secondary };
}
export function fromWorkspaceLayout(layout: WorkspaceLayout | null): SplitWorkspaceState {
  if (!layout) return INITIAL;
  return {
    ...INITIAL,
    mode: layout.mode,
    orientation: layout.orientation,
    ratio: clampRatio(layout.ratio),
    primary: layout.primary,
    secondary: layout.secondary,
  };
}

const INITIAL: SplitWorkspaceState = {
  mode: "single", orientation: "horizontal", ratio: 0.5,
  primary: null, secondary: null, focusedPane: "primary", syncScroll: false,
  narrowDrawersSnapshot: null,
};
let state: SplitWorkspaceState = { ...INITIAL };
const listeners = new Set<() => void>();
function emit(): void { state = { ...state }; listeners.forEach((fn) => fn()); }

export function useSplitWorkspace(): SplitWorkspaceState {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state, () => state);
}
export function getSplitWorkspace(): SplitWorkspaceState { return state; }
export function focusPane(pane: PaneId): void {
  if (state.focusedPane !== pane) bumpSelectionFocusEpoch();
  state = { ...state, focusedPane: pane };
  emit();
}
export function toggleSplitFocus(): void { focusPane(nextFocusedPane(state.focusedPane)); }
export function setSplitRatio(ratio: number): void { state = { ...state, ratio: clampRatio(ratio) }; emit(); }
export function setSplitSyncScroll(on: boolean): void { state = { ...state, syncScroll: on }; emit(); }
export function swapSplitPanes(): void {
  state = { ...state, primary: state.secondary, secondary: state.primary, focusedPane: nextFocusedPane(state.focusedPane) };
  emit();
}
export function setSplitState(patch: Partial<SplitWorkspaceState>): void { state = { ...state, ...patch, ratio: patch.ratio != null ? clampRatio(patch.ratio) : state.ratio }; emit(); }
export function resetSplitWorkspace(): void { state = { ...INITIAL }; emit(); }
