import { ASSOCIABLE, formatSize, isTauri, kindMeta } from "../platform";

export type RecentEntry = {
  path: string;
  name: string;
  kind: string;
  size: number;
  at: number;
};

type Props = {
  recent: RecentEntry[];
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
  onShowOnboarding: () => void;
  onOpenDemo?: () => void;
};

export default function Home({
  recent,
  onOpenFile,
  onOpenRecent,
  onShowOnboarding,
  onOpenDemo,
}: Props) {
  return (
    <div className="home">
      <div className="home-card">
        <div className="home-mark">Q</div>
        <div className="eyebrow">Quire · 只读文档查看器</div>
        <h1>把散落的纸页，收成一册。</h1>
        <p className="lede">
          PDF、Word、PPT、Excel、Markdown、纯文本 —— 拖进窗口，或者点下面的按钮。
        </p>

        <div className="chips" aria-hidden="true">
          {ASSOCIABLE.map((ext) => {
            const m = kindMeta(ext);
            return (
              <span key={ext} className="chip">
                <i style={{ background: m.color }} />
                <b>{m.label}</b>
                {m.cn}
              </span>
            );
          })}
        </div>

        <div className="actions">
          <button className="btn btn-primary" type="button" onClick={onOpenFile}>
            打开文件
          </button>
          {onOpenDemo ? (
            <button className="btn btn-ghost" type="button" onClick={onOpenDemo}>
              打开示例文稿
            </button>
          ) : null}
          <button className="btn btn-ghost" type="button" onClick={onShowOnboarding}>
            引导
          </button>
        </div>

        {recent.length > 0 ? (
          <div className="recent">
            <div className="recent-head">最近打开</div>
            {recent.map((r) => {
              const m = kindMeta(r.kind);
              return (
                <button
                  key={r.path}
                  type="button"
                  className="recent-item"
                  title={r.path}
                  onClick={() => onOpenRecent(r.path)}
                >
                  <span className="recent-kind" style={{ background: m.color }}>
                    {m.label}
                  </span>
                  <span className="recent-name">{r.name}</span>
                  <span className="recent-size">{formatSize(r.size)}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="fineprint">
          {isTauri
            ? "拖一个文件进窗口也可以 · 关掉就回到这里"
            : "浏览器预览模式 · 可打开 .md / .txt / .docx / .pptx / .xlsx 文件（PDF、默认应用关联需桌面端）"}
        </div>
      </div>
    </div>
  );
}