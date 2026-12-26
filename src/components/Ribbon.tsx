import { IconHome, IconOpenFile, IconOutline, IconSparkles } from "./icons";

type Props = {
  hasDoc: boolean;
  sidebarOpen: boolean;
  onHome: () => void;
  onOpenFile: () => void;
  onToggleSidebar: () => void;
  onOnboarding: () => void;
};

/** 左边的窄图标栏（Obsidian 式 ribbon）：首页 / 目录 / 打开文件 / 引导。 */
export default function Ribbon({
  hasDoc,
  sidebarOpen,
  onHome,
  onOpenFile,
  onToggleSidebar,
  onOnboarding,
}: Props) {
  return (
    <nav className="ribbon" aria-label="工具">
      <button
        className={`rb ${!hasDoc ? "active" : ""}`}
        type="button"
        title="首页"
        onClick={onHome}
      >
        <IconHome />
      </button>

      {hasDoc ? (
        <button
          className={`rb ${sidebarOpen ? "active" : ""}`}
          type="button"
          title="目录 / 大纲"
          onClick={onToggleSidebar}
        >
          <IconOutline />
        </button>
      ) : null}

      <button className="rb" type="button" title="打开文件" onClick={onOpenFile}>
        <IconOpenFile />
      </button>

      <div className="rb-gap" />

      <button className="rb" type="button" title="设置引导" onClick={onOnboarding}>
        <IconSparkles />
      </button>
    </nav>
  );
}