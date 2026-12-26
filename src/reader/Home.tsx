import { useEffect, useState } from "react";
import { formatSize, kindMeta } from "../platform";
import { formatTime, type RecentEntry } from "../lib/recent";
import TypeBadge from "../components/TypeBadge";
import {
  IconClose,
  IconFolder,
  IconOpenFile,
  IconSettings,
  IconUpload,
} from "../components/icons";

export type { RecentEntry };

type Props = {
  recent: RecentEntry[];
  preview: boolean;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
  onOpenSettings: () => void;
  onOpenDemo?: () => void;
};

const FORMAT_LINE = "PDF · DOCX · PPTX · XLSX · Markdown · TXT";

export default function Home({
  recent,
  preview,
  onOpenFile,
  onOpenRecent,
  onRemoveRecent,
  onClearRecent,
  onOpenSettings,
  onOpenDemo,
}: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!confirmClear) return;
    const id = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(id);
  }, [confirmClear]);

  return (
    <div className="home">
      <div className="home-inner">
        <header className="home-head">
          <div className="home-brand">
            <span className="home-logo" aria-hidden="true">
              Q
            </span>
            <div>
              <h1>Quire</h1>
              <p>把散落的纸页，收成一册。</p>
            </div>
          </div>
          <div className="home-head-actions">
            {preview ? <span className="preview-pill">浏览器预览 · 模拟数据</span> : null}
            <button className="btn btn-ghost" type="button" onClick={onOpenSettings}>
              <IconSettings size={15} />
              默认打开方式
            </button>
          </div>
        </header>

        <section className="home-open" aria-label="打开文件">
          <button className="open-primary" type="button" onClick={onOpenFile}>
            <span className="open-primary-icon" aria-hidden="true">
              <IconOpenFile size={22} />
            </span>
            <span className="open-primary-text">
              <b>打开文件</b>
              <i>点击选择文件，或把文件拖进窗口</i>
            </span>
            <kbd className="kbd">Ctrl O</kbd>
          </button>
          <div className="home-open-meta">
            <span>{FORMAT_LINE}</span>
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span>只读 · 离线 · 不改原件</span>
          </div>
          {onOpenDemo ? (
            <button className="link-btn demo-link" type="button" onClick={onOpenDemo}>
              没有现成文件？打开一份示例 Markdown →
            </button>
          ) : null}
        </section>

        <section className="recent" aria-label="最近打开">
          <div className="recent-head">
            <div className="recent-title">
              <h2>最近打开</h2>
              {recent.length > 0 ? <span className="recent-count">{recent.length} / 6</span> : null}
            </div>
            {recent.length > 0 ? (
              <div className="recent-head-actions">
                <span className="recent-note">只处理记录，不会删除原文件</span>
                {confirmClear ? (
                  <>
                    <button
                      className="btn btn-danger btn-sm"
                      type="button"
                      onClick={() => {
                        onClearRecent();
                        setConfirmClear(false);
                      }}
                    >
                      确认清空 {recent.length} 条记录
                    </button>
                    <button
                      className="btn btn-quiet btn-sm"
                      type="button"
                      onClick={() => setConfirmClear(false)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    className="btn btn-quiet btn-sm"
                    type="button"
                    onClick={() => setConfirmClear(true)}
                  >
                    清空记录
                  </button>
                )}
              </div>
            ) : null}
          </div>

          {recent.length === 0 ? (
            <div className="recent-empty">
              <IconUpload size={20} />
              <div>
                <b>还没有最近打开的文档</b>
                <span>成功打开并显示的文件才会出现在这里；失败的打开不会留下记录。</span>
              </div>
            </div>
          ) : (
            <ul className="recent-list">
              {recent.map((r) => (
                <li key={r.path} className="recent-row">
                  <button
                    className="recent-main"
                    type="button"
                    title={`${r.path}\n${kindMeta(r.kind).cn} · ${formatSize(r.size)}`}
                    onClick={() => onOpenRecent(r.path)}
                  >
                    <TypeBadge kind={r.kind} size={32} />
                    <span className="recent-text">
                      <span className="recent-name">{r.name}</span>
                      <span className="recent-dir" title={r.dir}>
                        <IconFolder size={12} />
                        <span>{r.dir || "（根目录）"}</span>
                      </span>
                    </span>
                    <span className="recent-meta">
                      <span className="recent-pos">{r.position || `${kindMeta(r.kind).cn} · ${formatSize(r.size)}`}</span>
                      <span className="recent-time">{formatTime(r.at, now)}</span>
                    </span>
                  </button>
                  <button
                    className="recent-remove"
                    type="button"
                    aria-label={`移除记录：${r.name}`}
                    title="移除这条记录（不会删除原文件）"
                    onClick={() => onRemoveRecent(r.path)}
                  >
                    <IconClose size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="home-foot">
          <span>
            <kbd className="kbd">Ctrl O</kbd> 打开文件
          </span>
          <span>
            <kbd className="kbd">Ctrl W</kbd> 关闭当前标签页
          </span>
          <span>
            <kbd className="kbd">Ctrl Tab</kbd> 切换标签页
          </span>
        </footer>
      </div>
    </div>
  );
}