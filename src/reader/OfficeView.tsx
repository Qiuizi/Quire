import { useEffect, useRef, useState } from "react";
import { type DocHandle, api, errorMessage } from "../platform";

type Props = {
  doc: DocHandle;
  active: boolean;
  onPresented: () => void;
  onFailed: (message: string) => void;
};

type ViewerHandle = { destroy?: () => void };

/**
 * Office 文档（DOCX / PPTX / XLSX）视图。
 * 解析与排版交给 @silurus/ooxml（Rust → WASM，Canvas 2D 绘制），
 * 这里负责把快照字节喂给对应的 Viewer 并管理生命周期；解析失败交给上层恢复卡（Q06）。
 */
export default function OfficeView({ doc, active, onPresented, onFailed }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const kind = doc.info.kind;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let viewer: ViewerHandle | null = null;
    host.innerHTML = "";
    setLoading(true);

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
            pageShadow: "0 18px 44px -20px rgba(0,0,0,.75), 0 0 0 1px rgba(255,255,255,.06)",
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
        if (cancelled) return;
        setLoading(false);
        // 等一帧，让 Canvas 真正画出来后再算“已呈现”
        requestAnimationFrame(() => {
          if (!cancelled) onPresented();
        });
      } catch (e) {
        if (cancelled) return;
        console.error(e);
        setLoading(false);
        const raw = errorMessage(e);
        const hint =
          kind === "docx" || kind === "pptx" || kind === "xlsx"
            ? "可能是文件已损坏，或是旧版二进制格式（.doc / .ppt / .xls）。Quire 目前支持 DOCX / PPTX / XLSX。"
            : "";
        onFailed(hint ? `${raw}。${hint}` : raw);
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
  }, [doc, kind, onPresented, onFailed]);

  return (
    <div className={`office-view ${active ? "" : "is-hidden"}`}>
      <div className="office-host" ref={hostRef} />
      {loading ? (
        <div className="office-loading" role="status">
          <span className="spinner" />
          <span>正在排版…</span>
        </div>
      ) : null}
    </div>
  );
}