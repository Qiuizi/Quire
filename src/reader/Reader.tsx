import { useCallback, useEffect, useRef, useState } from "react";
import {
  type OpenedDoc,
  type OutlineNode,
  api,
  formatSize,
  kindMeta,
} from "../platform";
import PdfView from "./PdfView";
import OfficeView from "./OfficeView";
import { IconMinus, IconPlus } from "../components/icons";

type Props = {
  doc: OpenedDoc;
  sidebarOpen: boolean;
};

export default function Reader({ doc, sidebarOpen }: Props) {
  const info = doc.info;
  const kind = info.kind;
  const meta = kindMeta(kind);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [md, setMd] = useState<{ html: string; outline: OutlineNode[] } | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [scale, setScale] = useState(1.2);
  const [currentPage, setCurrentPage] = useState(0);
  const [jump, setJump] = useState<{ page: number; nonce: number } | null>(null);

  // Markdown / 纯文本：读文本 → （md 时）转 HTML + 大纲
  useEffect(() => {
    if (kind !== "md" && kind !== "txt") return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const t = await api.readText(doc);
        if (cancelled) return;
        if (kind === "txt") {
          setText(t);
          setLoading(false);
          return;
        }
        const res = await api.markdownHtml(t);
        if (cancelled) return;
        setMd(res);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setLoadError(String(e instanceof Error ? e.message : e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, kind]);

  const onPageChange = useCallback((p: number) => setCurrentPage(p), []);

  const zoomBy = (delta: number) =>
    setScale((s) => Math.min(3, Math.max(0.5, Math.round((s + delta) * 100) / 100)));

  const scrollToHeading = (idx: number, title: string) => {
    const root = scrollRef.current;
    if (!root) return;
    const hs = Array.from(
      root.querySelectorAll<HTMLElement>(
        ".prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6",
      ),
    );
    const el = hs.find((h) => (h.textContent ?? "").trim() === title) ?? hs[idx];
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const pages = info.pages ?? 0;
  const isOffice = kind === "docx" || kind === "pptx" || kind === "xlsx";
  const hasOutline = kind === "md" && md && md.outline.length > 0;
  const hasPages = kind === "pdf" && pages > 0;

  return (
    <div className="reader">
      {sidebarOpen ? (
        <aside className="sidebar">
          {hasPages ? (
            <>
              <div className="side-head">
                页面 <span className="side-count">{pages}</span>
              </div>
              <div className="side-list">
                {Array.from({ length: pages }, (_, i) => (
                  <button
                    key={i}
                    type="button"
                    className={`side-item page ${currentPage === i ? "active" : ""}`}
                    onClick={() => setJump({ page: i, nonce: Date.now() })}
                  >
                    <span className="side-page-no">{i + 1}</span>
                    <span>第 {i + 1} 页</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {kind === "md" && hasOutline ? (
            <>
              <div className="side-head">
                大纲 <span className="side-count">{md.outline.length}</span>
              </div>
              <div className="side-list">
                {md.outline.map((n, i) => (
                  <button
                    key={i}
                    type="button"
                    className="side-item outline"
                    style={{ paddingLeft: 10 + (n.level - 1) * 14 }}
                    title={n.title}
                    onClick={() => scrollToHeading(i, n.title)}
                  >
                    {n.title}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {kind === "md" && md && md.outline.length === 0 ? (
            <div className="side-empty">没有标题，就没有大纲。</div>
          ) : null}

          <div className="side-info">
            <div className="side-info-row">
              <span>类型</span>
              <b>{meta.cn}</b>
            </div>
            <div className="side-info-row">
              <span>大小</span>
              <b>{formatSize(info.size)}</b>
            </div>
            {pages > 0 ? (
              <div className="side-info-row">
                <span>页数</span>
                <b>{pages}</b>
              </div>
            ) : null}
            <div className="side-info-path" title={info.path}>
              {info.path || info.name}
            </div>
          </div>
        </aside>
      ) : null}

      <div className="content-wrap">
        <main className={`content kind-${kind}`} ref={scrollRef}>
          {kind === "pdf" ? (
            <PdfView
              doc={doc}
              scale={scale}
              scrollRef={scrollRef}
              jumpToPage={jump}
              onPageChange={onPageChange}
            />
          ) : null}

          {isOffice ? <OfficeView doc={doc} /> : null}

          {kind === "md" ? (
            loading ? (
              <div className="view-loading">
                <span className="spinner" />
                <span>正在排版…</span>
              </div>
            ) : loadError ? (
              <ErrorCard title="这份笔记打不开" detail={loadError} />
            ) : md ? (
              <article className="prose" dangerouslySetInnerHTML={{ __html: md.html }} />
            ) : null
          ) : null}

          {kind === "txt" ? (
            loading ? (
              <div className="view-loading">
                <span className="spinner" />
                <span>正在读取…</span>
              </div>
            ) : loadError ? (
              <ErrorCard title="这份文本打不开" detail={loadError} />
            ) : (
              <pre className="plain-text">{text ?? ""}</pre>
            )
          ) : null}

          {!["pdf", "docx", "pptx", "xlsx", "md", "txt"].includes(kind) ? (
            <ErrorCard
              title="暂不支持这种格式"
              detail={`「${info.name}」是 ${meta.cn}（.${kind}）。Quire 目前只读 PDF、DOCX、PPTX、XLSX、Markdown 和纯文本。`}
            />
          ) : null}
        </main>

        {kind === "pdf" && pages > 0 ? (
          <div className="float-bar" role="toolbar" aria-label="缩放与页码">
            <button className="fb-btn" type="button" title="缩小" onClick={() => zoomBy(-0.1)}>
              <IconMinus size={16} />
            </button>
            <button
              className="fb-pct"
              type="button"
              title="恢复默认缩放"
              onClick={() => setScale(1.2)}
            >
              {Math.round(scale * 100)}%
            </button>
            <button className="fb-btn" type="button" title="放大" onClick={() => zoomBy(0.1)}>
              <IconPlus size={16} />
            </button>
            <span className="fb-sep" />
            <span className="fb-page">
              {currentPage + 1} / {pages}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ErrorCard({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <div className="view-error">
      <div className="view-error-title">{title}</div>
      <div className="view-error-detail">{detail}</div>
    </div>
  );
}