import { type OpenedDoc, isTauri, kindMeta, winCtl } from "../platform";
import { IconWinClose, IconWinMax, IconWinMin } from "./icons";

type Props = {
  phase: "boot" | "onboarding" | "app";
  doc: OpenedDoc | null;
  onHome: () => void;
  onCloseDoc: () => void;
};

/**
 * 无边框窗口的自绘标题栏：品牌标 + 当前文档标签 + 拖拽区 + 窗口控制。
 * 浏览器预览模式下不渲染窗口控制按钮。
 */
export default function Titlebar({ phase, doc, onHome, onCloseDoc }: Props) {
  const showTab = phase === "app" && doc !== null;

  return (
    <header className="titlebar" data-tauri-drag-region>
      <button
        className="tb-brand"
        type="button"
        title="Quire · 首页"
        onClick={onHome}
      >
        <span className="tb-logo">Q</span>
      </button>

      {phase === "onboarding" ? <span className="tb-crumb">设置引导</span> : null}
      {phase === "app" && !doc ? <span className="tb-crumb">首页</span> : null}

      {showTab && doc ? (
        <div className="tb-tab" title={doc.info.path || doc.info.name}>
          <span
            className="tb-tab-dot"
            style={{ background: kindMeta(doc.info.kind).color }}
          />
          <span className="tb-tab-name">{doc.info.name}</span>
          <button
            className="tb-tab-x"
            type="button"
            aria-label="关闭文档"
            title="关闭文档"
            onClick={onCloseDoc}
          >
            <IconWinClose />
          </button>
        </div>
      ) : null}

      <div className="tb-drag" data-tauri-drag-region />

      {isTauri ? (
        <div className="win-controls">
          <button
            className="wc"
            type="button"
            aria-label="最小化"
            title="最小化"
            onClick={() => void winCtl.minimize()}
          >
            <IconWinMin />
          </button>
          <button
            className="wc"
            type="button"
            aria-label="最大化"
            title="最大化 / 还原"
            onClick={() => void winCtl.toggleMaximize()}
          >
            <IconWinMax />
          </button>
          <button
            className="wc close"
            type="button"
            aria-label="关闭窗口"
            title="关闭"
            onClick={() => void winCtl.close()}
          >
            <IconWinClose />
          </button>
        </div>
      ) : null}
    </header>
  );
}