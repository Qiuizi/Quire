import { formatSize, isTauri, kindMeta } from "../platform";
import TypeBadge from "../components/TypeBadge";
import { IconUpload } from "../components/icons";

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
  onOpenDemo?: () => void;
};

const HOME_DOTS = ["pdf", "docx", "pptx", "xlsx", "md", "txt"];

export default function Home({ recent, onOpenFile, onOpenRecent, onOpenDemo }: Props) {
  return (
    <div className="home">
      <div className="home-inner">
        <section className="home-hero">
          <div className="home-mark">Q</div>
          <div className="home-hero-text">
            <h1>Quire</h1>
            <p>把散落的纸页，收成一册。</p>
          </div>
        </section>

        <button className="drop-card" type="button" onClick={onOpenFile}>
          <span className="drop-icon">
            <IconUpload size={22} />
          </span>
          <span className="drop-text">
            <b>打开文档</b>
            <i>{isTauri ? "点击选择，或把文件拖进窗口" : "点击选择本地文件 · 浏览器预览"}</i>
          </span>
          <span className="drop-kinds" aria-hidden="true">
            {HOME_DOTS.map((k) => (
              <span
                key={k}
                className="drop-dot"
                style={{ background: kindMeta(k).color }}
                title={kindMeta(k).label}
              />
            ))}
          </span>
        </button>

        {onOpenDemo ? (
          <button className="demo-link" type="button" onClick={onOpenDemo}>
            没有文件？打开一份示例文稿 →
          </button>
        ) : null}

        {recent.length > 0 ? (
          <section className="recent">
            <div className="recent-head">最近打开</div>
            <div className="recent-grid">
              {recent.map((r) => (
                <button
                  key={r.path}
                  type="button"
                  className="file-card"
                  title={r.path}
                  onClick={() => onOpenRecent(r.path)}
                >
                  <TypeBadge kind={r.kind} size={38} />
                  <span className="file-info">
                    <span className="file-name">{r.name}</span>
                    <span className="file-meta">
                      {kindMeta(r.kind).cn} · {formatSize(r.size)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}