import { createStore } from "../lib/store";
import type { DrawerSegment } from "../viewers/adapter";

export type InspectorTab = "info" | "typography" | "annotations";

export interface LayoutState {
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  drawerSegment: DrawerSegment;
  inspectorTab: InspectorTab;
}

const DEFAULTS: LayoutState = {
  leftOpen: true,
  rightOpen: false,
  leftWidth: 240,
  rightWidth: 264,
  drawerSegment: "outline",
  inspectorTab: "typography",
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function normalize(raw: unknown): LayoutState {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.leftOpen === "boolean") out.leftOpen = r.leftOpen;
  if (typeof r.rightOpen === "boolean") out.rightOpen = r.rightOpen;
  if (typeof r.leftWidth === "number" && Number.isFinite(r.leftWidth)) out.leftWidth = clamp(r.leftWidth, 200, 360);
  if (typeof r.rightWidth === "number" && Number.isFinite(r.rightWidth)) out.rightWidth = clamp(r.rightWidth, 240, 360);
  if (r.drawerSegment === "outline" || r.drawerSegment === "thumbnails" || r.drawerSegment === "annotations") {
    out.drawerSegment = r.drawerSegment;
  }
  if (r.inspectorTab === "info" || r.inspectorTab === "typography" || r.inspectorTab === "annotations") {
    out.inspectorTab = r.inspectorTab;
  }
  return out;
}

export const layoutStore = createStore<LayoutState>("quire.layout.v1", normalize, () => ({ ...DEFAULTS }));

export function useLayout(): LayoutState {
  return layoutStore.use();
}

function patch(p: Partial<LayoutState>): void {
  layoutStore.set(normalize({ ...layoutStore.get(), ...p }));
}

export function toggleLeft(): void {
  patch({ leftOpen: !layoutStore.get().leftOpen });
}

export function toggleRight(): void {
  patch({ rightOpen: !layoutStore.get().rightOpen });
}

export function setLeftOpen(open: boolean): void {
  patch({ leftOpen: open });
}

export function setRightOpen(open: boolean): void {
  patch({ rightOpen: open });
}

export function setLeftWidth(w: number): void {
  patch({ leftWidth: clamp(w, 200, 360) });
}

export function setRightWidth(w: number): void {
  patch({ rightWidth: clamp(w, 240, 360) });
}

export function setDrawerSegment(seg: DrawerSegment): void {
  patch({ drawerSegment: seg });
}

export function setInspectorTab(tab: InspectorTab): void {
  patch({ inspectorTab: tab });
}

export function toggleInspectorTab(tab: InspectorTab): void {
  const st = layoutStore.get();
  if (st.rightOpen && st.inspectorTab === tab) patch({ rightOpen: false });
  else patch({ rightOpen: true, inspectorTab: tab });
}