//! 主题：跟随系统 / 浅色 / 深色。首帧由 index.html 内联脚本先行确定，这里负责运行时切换。

import { useCallback, useEffect, useState } from "react";
import { prefsStore } from "./prefs";

export type ThemePref = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_PREFS: ThemePref[] = ["system", "light", "dark"];

/** index.html 首帧脚本与运行时共用这段判断的等价实现。 */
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
  // 注意：不能调用 winCtl.setTheme(theme) 覆盖原生窗口主题——WebView2 的 prefers-color-scheme
  // 会跟随窗口主题，导致「跟随系统」读到的是上次显式选择而非真实系统主题。页面自绘全部颜色。
}

/**
 * 读取当前生效主题。prefs 变化、系统主题变化都会触发重算与重新应用。
 * 只有用户显式点选主题时才写入偏好；跟随系统不算“显式选择”。
 */
export function useTheme() {
  const prefs = prefsStore.use();
  const [sys, setSys] = useState<ResolvedTheme>(systemTheme);

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const onChange = () => setSys(mq!.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolved: ResolvedTheme = prefs.theme === "system" ? sys : prefs.theme;

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  const setPref = useCallback((theme: ThemePref) => prefsStore.patch({ theme }), []);
  const toggle = useCallback(() => {
    prefsStore.patch({ theme: resolved === "dark" ? "light" : "dark" });
  }, [resolved]);

  return { pref: prefs.theme, resolved, setPref, toggle };
}