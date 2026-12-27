import { useCallback, useEffect, useSyncExternalStore } from "react";
import { createStore } from "../lib/store";
import { canonicalPath } from "../lib/recent";

export type ThemePref = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type PaperId = "white" | "ivory" | "almond" | "sage";
export type ReadingFont = "serif" | "sans" | "mono";

export interface AppearanceState {
  theme: ThemePref;
  paper: PaperId;
  fontFamily: ReadingFont;
  fontSize: number;
  lineHeight: number;
  measure: number;
  invertByPath: Record<string, boolean>;
  /** Legacy field kept for old settings/preview compatibility (网格 default). */
  homeView: "grid" | "list";
}

export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 28;
export const LINE_HEIGHT_MIN = 1.4;
export const LINE_HEIGHT_MAX = 2.2;
export const MEASURE_MIN = 40;
export const MEASURE_MAX = 100;

export const PAPER_OPTIONS: Array<{ id: PaperId; label: string }> = [
  { id: "white", label: "纯白" },
  { id: "ivory", label: "暖米纸" },
  { id: "almond", label: "杏仁" },
  { id: "sage", label: "豆绿" },
];

export const READING_FONTS: Array<{ id: ReadingFont; label: string }> = [
  { id: "serif", label: "衬线" },
  { id: "sans", label: "无衬线" },
  { id: "mono", label: "等宽" },
];

/** Keep the same key as legacy preferences so index.html can set data-theme before first paint. */
export const APPEARANCE_KEY = "quire.preferences.v1";

const DEFAULTS: AppearanceState = {
  theme: "light",
  paper: "white",
  fontFamily: "serif",
  fontSize: 17,
  lineHeight: 1.85,
  measure: 68,
  invertByPath: {},
  homeView: "grid",
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function normalize(raw: unknown): AppearanceState {
  const out: AppearanceState = { ...DEFAULTS, invertByPath: {} };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (r.theme === "system" || r.theme === "light" || r.theme === "dark") out.theme = r.theme;
  if (r.paper === "white" || r.paper === "ivory" || r.paper === "almond" || r.paper === "sage") out.paper = r.paper;
  if (r.fontFamily === "serif" || r.fontFamily === "sans" || r.fontFamily === "mono") out.fontFamily = r.fontFamily;
  if (typeof r.fontSize === "number" && Number.isFinite(r.fontSize)) {
    out.fontSize = clamp(Math.round(r.fontSize), FONT_SIZE_MIN, FONT_SIZE_MAX);
  }
  if (typeof r.lineHeight === "number" && Number.isFinite(r.lineHeight)) {
    out.lineHeight = clamp(Math.round(r.lineHeight * 20) / 20, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX);
  }
  if (typeof r.measure === "number" && Number.isFinite(r.measure)) {
    out.measure = clamp(Math.round(r.measure / 2) * 2, MEASURE_MIN, MEASURE_MAX);
  }
  if (r.invertByPath && typeof r.invertByPath === "object") {
    for (const [k, v] of Object.entries(r.invertByPath as Record<string, unknown>)) {
      if (v === true) out.invertByPath[canonicalPath(k)] = true;
    }
  }
  if (r.homeView === "grid" || r.homeView === "list") out.homeView = r.homeView;
  return out;
}

export const appearanceStore = createStore<AppearanceState>(APPEARANCE_KEY, normalize, () => ({ ...DEFAULTS, invertByPath: {} }));

export function useAppearance(): AppearanceState {
  return appearanceStore.use();
}

export function setAppearance(patch: Partial<AppearanceState>): void {
  appearanceStore.set(normalize({ ...appearanceStore.get(), ...patch }));
}

export function setPaper(paper: PaperId): void {
  setAppearance({ paper });
}

export function setDocInverted(path: string, on: boolean): void {
  const cur = appearanceStore.get();
  const map = { ...cur.invertByPath };
  const key = canonicalPath(path);
  if (on) map[key] = true;
  else delete map[key];
  appearanceStore.set({ ...cur, invertByPath: map });
}

export function isDocInverted(path: string): boolean {
  return appearanceStore.get().invertByPath[canonicalPath(path)] === true;
}

/* ------------------------------ theme runtime ------------------------------ */

export function systemTheme(): ResolvedTheme {
  try {
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function resolveTheme(pref: ThemePref): ResolvedTheme {
  return pref === "system" ? systemTheme() : pref;
}

export function applyResolvedTheme(theme: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  if (root.style.colorScheme !== theme) root.style.colorScheme = theme;
}

function subscribeSystemTheme(cb: () => void): () => void {
  let mq: MediaQueryList | null = null;
  try {
    mq = window.matchMedia("(prefers-color-scheme: dark)");
  } catch {
    return () => undefined;
  }
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

export function useTheme() {
  const pref = appearanceStore.use().theme;
  const sys = useSyncExternalStore(subscribeSystemTheme, systemTheme, () => "light" as const);
  const resolved: ResolvedTheme = pref === "system" ? sys : pref;

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  const setPref = useCallback((theme: ThemePref) => {
    const cur = appearanceStore.get();
    appearanceStore.set({ ...cur, theme });
  }, []);
  const toggle = useCallback(() => {
    const cur = appearanceStore.get();
    appearanceStore.set({ ...cur, theme: resolved === "dark" ? "light" : "dark" });
  }, [resolved]);

  return { pref, resolved, setPref, toggle };
}

export function useResolvedTheme(): ResolvedTheme {
  return useTheme().resolved;
}