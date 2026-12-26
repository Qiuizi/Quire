import { useEffect, useRef, useState } from "react";
import { type OpenedDoc, api } from "../platform";

type Props = {
  doc: OpenedDoc;
  scale: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  jumpToPage: { page: number; nonce: number } | null;
  onPageChange: (page: number) => void;
};

/** 连续滚动的 PDF 视图：每页按需通过 Rust（hayro）渲染成 PNG。 */
export default function PdfView({
  doc,
  scale,
  scrollRef,
  jumpToPage,
  onPageChange,
}: Props) {
  const pages = doc.info.pages ?? 0;

  // 跟随滚动计算当前页
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let raf = 0;
    const compute = () => {
      const els = Array.from(root.querySelectorAll<HTMLElement>(".pdf-page"));
      if (!els.length) return;
      const rootTop = root.getBoundingClientRect().top;
      const line = rootTop + 96;
      let current = 0;
      for (const el of els) {
        const top = el.getBoundingClientRect().top;
        if (top <= line) current = Number(el.dataset.page ?? 0);
        else break;
      }
      onPageChange(current);
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(compute);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    compute();
    return () => {
      root.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [scrollRef, onPageChange, pages]);

  // 侧栏点击页码 → 滚动到该页
  useEffect(() => {
    if (!jumpToPage) return;
    const el = document.getElementById(`pdf-page-${jumpToPage.page}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [jumpToPage]);

  if (pages === 0) {
    return <div className="view-error">这份 PDF 没有可显示的页面。</div>;
  }

  return (
    <div className="pdf-stack">
      {Array.from({ length: pages }, (_, i) => (
        <PdfPage
          key={i}
          doc={doc}
          index={i}
          scale={scale}
          scrollRef={scrollRef}
        />
      ))}
    </div>
  );
}

function PdfPage({
  doc,
  index,
  scale,
  scrollRef,
}: {
  doc: OpenedDoc;
  index: number;
  scale: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const urlRef = useRef<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [img, setImg] = useState<{ url: string; scale: number; cssWidth: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 可见性
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const root = scrollRef.current;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === el) setVisible(entry.isIntersecting);
        }
      },
      { root, rootMargin: "900px 0px", threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRef]);

  // 按需渲染
  useEffect(() => {
    if (!visible) return;
    if (error) return;
    if (img && img.scale === scale) return;

    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const buf = await api.renderPdfPage(doc, index, scale * dpr);
        if (cancelled) return;
        if (!buf) {
          setError("浏览器预览模式不支持 PDF 渲染，请在桌面端打开这份文件。");
          setLoading(false);
          return;
        }
        const blob = new Blob([buf], { type: "image/png" });
        const url = URL.createObjectURL(blob);
        const probe = new Image();
        probe.onload = () => {
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          if (urlRef.current) URL.revokeObjectURL(urlRef.current);
          urlRef.current = url;
          setImg({
            url,
            scale,
            cssWidth: Math.round(probe.naturalWidth / dpr),
          });
          setLoading(false);
        };
        probe.onerror = () => {
          URL.revokeObjectURL(url);
          if (!cancelled) {
            setError("这一页渲染失败了。");
            setLoading(false);
          }
        };
        probe.src = url;
      } catch (e) {
        if (!cancelled) {
          setError(String(e instanceof Error ? e.message : e));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, scale, index, doc, img, error]);

  // 卸载时回收最后一个 blob URL
  useEffect(() => {
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  return (
    <div id={`pdf-page-${index}`} ref={holder} className="pdf-page" data-page={index}>
      <div
        className={`pdf-sheet ${img ? "has-img" : ""}`}
        style={img ? { width: img.cssWidth } : undefined}
      >
        {img ? (
          <img src={img.url} alt={`第 ${index + 1} 页`} draggable={false} />
        ) : null}
        {!img && !error ? (
          <div className="pdf-placeholder">
            <span className="spinner dark" />
            <span>第 {index + 1} 页</span>
          </div>
        ) : null}
        {error ? <div className="pdf-error">{error}</div> : null}
        {loading && img ? <div className="pdf-updating">重新渲染…</div> : null}
      </div>
      <div className="pdf-page-no">{index + 1}</div>
    </div>
  );
}