import { useEffect, useRef, useState } from "react";
import { type OpenedDoc, api } from "../platform";

type Props = {
  doc: OpenedDoc;
};

type ViewerHandle = { destroy?: () => void };

/**
 * Office 文档（DOCX / PPTX / XLSX）视图。
 * 解析与排版交给 @silurus/ooxml（Rust → WASM，Canvas 2D 绘制），
 * 这里只负责把文件字节喂给对应的 ScrollViewer 并管理生命周期。
 */
export default function OfficeView({ doc }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const kind = doc.info.kind;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let viewer: ViewerHandle | null = null;
    host.innerHTML = "";
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const bytes = await api.readBytes(doc);
        if (cancelled) return;

        if (kind === "docx") {
          const { DocxScrollViewer } = await import("@silurus/ooxml/docx");
          const v = new DocxScrollViewer(host, {
            background: "transparent",
            gap: 24,
            paddingTop: 16,
            pageShadow: "0 24px 54px -22px rgba(0,0,0,.85), 0 0 0 1px rgba(255,255,255,.06)",
          });
          viewer = v;
          await v.load(bytes);
        } else if (kind === "pptx") {
          const { PptxScrollViewer } = await import("@silurus/ooxml/pptx");
          const v = new PptxScrollViewer(host, {
            background: "transparent",
            gap: 24,
            paddingTop: 16,
          });
          viewer = v;
          await v.load(bytes);
        } else if (kind === "xlsx") {
          const { XlsxViewer } = await import("@silurus/ooxml/xlsx");
          const v = new XlsxViewer(host);
          viewer = v;
          await v.load(bytes);
        } else {
          throw new Error(`不支持的 Office 类型：${kind}`);
        }
        if (!cancelled) setLoading(false);
      } catch (e) {
        if (!cancelled) {
          console.error(e);
          setError(String(e instanceof Error ? e.message : e));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        viewer?.destroy?.();
      } catch (e) {
        console.warn("destroy viewer failed", e);
      }
    };
  }, [doc, kind]);

  return (
    <div className="office-view">
      <div className="office-host" ref={hostRef} />
      {loading && !error ? (
        <div className="office-loading">
          <span className="spinner dark" />
          <span>正在排版…</span>
        </div>
      ) : null}
      {error ? (
        <div className="office-error">
          <div className="view-error-title">这份文件打不开</div>
          <div className="view-error-detail">{error}</div>
          <div className="view-error-hint">
            可能是文件损坏，或者是较老的二进制格式（.doc / .ppt / .xls）。Quire 目前支持 DOCX / PPTX / XLSX。
          </div>
        </div>
      ) : null}
    </div>
  );
}