import { useEffect, useState } from "react";
import {
  useTheme,
  useAppearance,
  setAppearance,
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  type ThemePref,
} from "../stores/appearanceStore";
import Onboarding from "../onboarding/Onboarding";
import { IconCheck, IconMinus, IconPlus } from "../components/icons";

type Props = {
  onClose: () => void;
};

const LINE_HEIGHTS = [
  { value: 1.5, label: "紧凑" },
  { value: 1.85, label: "标准" },
  { value: 2.1, label: "宽松" },
] as const;

const THEME_OPTIONS: Array<{
  value: ThemePref;
  label: string;
  desc?: string;
  testid: string;
  swatch: string;
}> = [
  {
    value: "system",
    label: "跟随系统",
    desc: "随 Windows 浅色/深色自动切换",
    testid: "settings-theme-system",
    swatch: "theme-swatch-split",
  },
  { value: "light", label: "浅色", testid: "settings-theme-light", swatch: "theme-swatch-light" },
  { value: "dark", label: "深色", testid: "settings-theme-dark", swatch: "theme-swatch-dark" },
];

/**
 * 设置视图：外观（主题）、阅读偏好（字号 / 行距 / 首页视图）、默认打开方式引导。
 * 全部偏好只存本机；Esc 关闭本页（输入法组合期间不抢按键）。
 */
export default function Settings({ onClose }: Props) {
  const { pref, resolved, setPref } = useTheme();
  const prefs = useAppearance();
  const [wizardOpen, setWizardOpen] = useState(false);

  // Esc 关闭设置页；组合期间（IME）不拦截；初始引导浮层打开时 Esc 仅退出引导，不连带关闭设置页
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || wizardOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, wizardOpen]);

  const changeFontSize = (delta: number) => {
    const next = Math.min(
      FONT_SIZE_MAX,
      Math.max(FONT_SIZE_MIN, prefs.fontSize + delta),
    );
    setAppearance({ fontSize: next });
  };

  const preferredLineHeights = LINE_HEIGHTS.filter((l) => l.value >= 1.4 && l.value <= 2.2);
  const lineHeightOptions = preferredLineHeights;

  return (
    <div className="settings-view" role="dialog" aria-modal="false" aria-labelledby="settings-title">
      <div className="settings-head">
        <div className="settings-head-text">
          <h1 id="settings-title" className="settings-title">
            设置
          </h1>
          <p className="settings-sub">外观、阅读偏好与 Windows 默认打开方式都只保存在本机。</p>
        </div>
        <button className="btn" type="button" onClick={onClose}>
          关闭设置
        </button>
      </div>

      <section className="settings-card" aria-labelledby="settings-appearance">
        <h2 id="settings-appearance" className="settings-card-title">
          外观
        </h2>
        <div className="theme-options" role="radiogroup" aria-label="主题外观">
          {THEME_OPTIONS.map((opt) => {
            const active = pref === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={opt.testid}
                className={`theme-option ${active ? "active" : ""}`}
                onClick={() => setPref(opt.value)}
              >
                <span className={`theme-swatch ${opt.swatch}`} aria-hidden="true" />
                <span className="theme-option-text">
                  <span className="theme-option-label">{opt.label}</span>
                  {opt.desc ? <span className="theme-option-desc">{opt.desc}</span> : null}
                </span>
                <span className="theme-option-check" aria-hidden="true">
                  {active ? <IconCheck size={13} /> : null}
                </span>
              </button>
            );
          })}
        </div>
        <p className="settings-hint">当前生效：{resolved === "dark" ? "深色" : "浅色"}</p>
      </section>

      <section className="settings-card" aria-labelledby="settings-reading">
        <h2 id="settings-reading" className="settings-card-title">
          阅读偏好
        </h2>

        <div className="field-row">
          <span className="field-label">正文字号</span>
          <div className="stepper">
            <button
              type="button"
              aria-label="减小字号"
              onClick={() => changeFontSize(-1)}
              disabled={prefs.fontSize <= FONT_SIZE_MIN}
            >
              <IconMinus size={14} />
            </button>
            <span className="step-val">{prefs.fontSize}px</span>
            <button
              type="button"
              aria-label="增大字号"
              onClick={() => changeFontSize(1)}
              disabled={prefs.fontSize >= FONT_SIZE_MAX}
            >
              <IconPlus size={14} />
            </button>
          </div>
        </div>

        <div className="field-row">
          <span className="field-label">行距</span>
          <div className="segmented" role="group" aria-label="行距">
            {lineHeightOptions.map((l) => (
              <button
                key={l.value}
                type="button"
                className={prefs.lineHeight === l.value ? "active" : ""}
                onClick={() => setAppearance({ lineHeight: l.value })}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field-row">
          <span className="field-label">首页默认视图</span>
          <div className="segmented" role="group" aria-label="首页默认视图">
            <button
              type="button"
              className={prefs.homeView === "list" ? "active" : ""}
              onClick={() => setAppearance({ homeView: "list" })}
            >
              列表
            </button>
            <button
              type="button"
              className={prefs.homeView === "grid" ? "active" : ""}
              onClick={() => setAppearance({ homeView: "grid" })}
            >
              网格
            </button>
          </div>
        </div>
      </section>

      <section className="settings-card settings-card-ob" aria-labelledby="settings-defaults">
        <h2 id="settings-defaults" className="settings-card-title">
          默认打开方式
        </h2>
        <p className="settings-sub">
          需要把常用类型设为 Windows 默认打开方式时，可重新运行初始引导。Quire
          只读、不改原件，只有在你确认时才会写入系统登记。
        </p>
        <div className="settings-ob-actions">
          <button type="button" className="btn btn-primary" onClick={() => setWizardOpen(true)}>
            重新运行初始引导
          </button>
        </div>
      </section>

      {wizardOpen ? (
        <Onboarding
          onFinish={() => {
            setWizardOpen(false);
            onClose();
          }}
          onSkip={() => setWizardOpen(false)}
        />
      ) : null}
    </div>
  );
}
