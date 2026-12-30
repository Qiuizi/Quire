import type { AdapterRuntime } from "../viewers/adapter";
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LINE_HEIGHT_MAX,
  LINE_HEIGHT_MIN,
  MEASURE_MAX,
  MEASURE_MIN,
  PAPER_OPTIONS,
  READING_FONTS,
  isDocInverted,
  setAppearance,
  setDocInverted,
  setPaper,
  useAppearance,
  useTheme,
  type ReadingFont,
} from "../stores/appearanceStore";
import { kindMeta, legacyKind } from "../lib/kind";
import DocxFormatInspector from "./DocxFormatInspector";
import { useDocxEdit } from "../stores/docxEditStore";

function stepValue(v: number, delta: number, min: number, max: number, precision = 0): number {
  const p = Math.pow(10, precision);
  const next = Math.round((v + delta) * p) / p;
  return Math.min(max, Math.max(min, next));
}

export default function TypographyPanel({
  tabId,
  adapter,
}: {
  tabId: string | null;
  adapter: AdapterRuntime | null;
}) {
  const a = useAppearance();
  const docxEdit = useDocxEdit();
  const docxEditing = Boolean(adapter?.kind === "docx" && docxEdit.active && docxEdit.activeTabId === tabId);
  const { resolved: theme } = useTheme();
  const typographyEnabled = !adapter || adapter.capabilities.typography;
  const fixedLabel = adapter ? kindMeta(legacyKind(adapter.handle.kind)).label : "";
  const inverted = adapter ? isDocInverted(adapter.handle.path) : false;
  const toggleInvert = (on: boolean) => {
    if (!adapter) return;
    setDocInverted(adapter.handle.path, on);
  };

  return (
    <div className="insp-body typo-panel" data-tab={tabId ?? "library"}>
      {docxEditing ? <DocxFormatInspector /> : null}
      {adapter && !typographyEnabled ? (
        <div className="insp-note">{fixedLabel} 为固定版式，仅反色影响页面显示</div>
      ) : null}

      <div className="typo-section">
        <div className="typo-label">正文字体</div>
        <div className="segmented typo-seg" role="group" aria-label="正文字体">
          {READING_FONTS.map((f) => (
            <button
              key={f.id}
              type="button"
              disabled={!typographyEnabled}
              className={a.fontFamily === f.id ? "active" : ""}
              style={{ fontFamily: f.id === "serif" ? "var(--font-reading-serif)" : f.id === "sans" ? "var(--font-reading-sans)" : "var(--font-mono)" }}
              onClick={() => setAppearance({ fontFamily: f.id as ReadingFont })}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="typo-section">
        <div className="typo-label-row">
          <span className="typo-label">字号</span>
          <span className="typo-val">{a.fontSize}px</span>
        </div>
        <div className="typo-slider-row">
          <input
            type="range"
            aria-label="字号"
            min={FONT_SIZE_MIN}
            max={FONT_SIZE_MAX}
            step={1}
            disabled={!typographyEnabled}
            value={a.fontSize}
            onChange={(e) => setAppearance({ fontSize: Number(e.target.value) })}
          />
        </div>
      </div>

      <div className="typo-section">
        <div className="typo-label-row">
          <span className="typo-label">行高</span>
          <span className="typo-val">{a.lineHeight.toFixed(2)}</span>
        </div>
        <input
          type="range"
          aria-label="行高"
          min={LINE_HEIGHT_MIN}
          max={LINE_HEIGHT_MAX}
          step={0.05}
          disabled={!typographyEnabled}
          value={a.lineHeight}
          onChange={(e) => setAppearance({ lineHeight: stepValue(Number(e.target.value), 0, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX, 2) })}
        />
      </div>

      <div className="typo-section">
        <div className="typo-label-row">
          <span className="typo-label">版心</span>
          <span className="typo-val">{a.measure} 字</span>
        </div>
        <input
          type="range"
          aria-label="版心宽度"
          min={MEASURE_MIN}
          max={MEASURE_MAX}
          step={2}
          disabled={!typographyEnabled}
          value={a.measure}
          onChange={(e) => setAppearance({ measure: Number(e.target.value) })}
        />
      </div>

      <div className="typo-section">
        <div className="typo-label">阅读纸感</div>
        <div className="paper-options" role="radiogroup" aria-label="阅读纸感">
          {PAPER_OPTIONS.map((opt) => {
            const active = a.paper === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`paper-option${active ? " is-active" : ""}`}
                onClick={() => setPaper(opt.id)}
              >
                <span className="paper-swatch" data-paper={opt.id} aria-hidden="true" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {theme === "dark" && adapter ? (
        <div className="typo-section">
          <label className="typo-toggle">
            <input
              type="checkbox"
              checked={inverted}
              onChange={(e) => toggleInvert(e.target.checked)}
            />
            <span>深色反色显示文档</span>
          </label>
          <div className="typo-hint">仅影响显示，不重新渲染位图、不改动文件。当前文档记忆。</div>
        </div>
      ) : null}
    </div>
  );
}
