//! 界面偏好：主题、正文字号、行距、首页视图。存于 quire.preferences.v1。

import { createStore, type Store } from "./store";
import type { ThemePref } from "./theme";

export interface Prefs {
  /** system = 跟随系统（默认）；light / dark = 用户显式选择 */
  theme: ThemePref;
  /** Markdown / TXT 正文基础字号（px） */
  fontSize: number;
  /** Markdown / TXT 正文行高倍数 */
  lineHeight: number;
  /** 首页最近文件默认视图 */
  homeView: "list" | "grid";
}

export const PREFS_KEY = "quire.preferences.v1";

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  fontSize: 18,
  lineHeight: 1.8,
  homeView: "list",
};

export const FONT_SIZE_MIN = 15;
export const FONT_SIZE_MAX = 22;
export const LINE_HEIGHT_MIN = 1.5;
export const LINE_HEIGHT_MAX = 2.1;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function normalizePrefs(raw: unknown): Prefs {
  const out: Prefs = { ...DEFAULT_PREFS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (r.theme === "system" || r.theme === "light" || r.theme === "dark") out.theme = r.theme;
  if (typeof r.fontSize === "number" && Number.isFinite(r.fontSize)) {
    out.fontSize = clamp(Math.round(r.fontSize), FONT_SIZE_MIN, FONT_SIZE_MAX);
  }
  if (typeof r.lineHeight === "number" && Number.isFinite(r.lineHeight)) {
    out.lineHeight = clamp(Math.round(r.lineHeight * 100) / 100, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX);
  }
  if (r.homeView === "list" || r.homeView === "grid") out.homeView = r.homeView;
  return out;
}

export const prefsStore: Store<Prefs> = createStore<Prefs>(PREFS_KEY, normalizePrefs, () => ({ ...DEFAULT_PREFS }));

export function usePrefs(): Prefs {
  return prefsStore.use();
}

export function updatePrefs(patch: Partial<Prefs>): void {
  prefsStore.set(normalizePrefs({ ...prefsStore.get(), ...patch }));
}

export function readPrefs(): Prefs {
  return prefsStore.get();
}