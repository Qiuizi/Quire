import { useState, type CSSProperties } from "react";
import { normalizeTextDir, normalizeTextSource, type PageTextLayer } from "../../services/contract";

export function PdfCopyPageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copyPlain = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* ignore */ }
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className="pdf-copy-page-text" onClick={() => void copyPlain()}>
      {copied ? "已复制" : "复制本页文字"}
    </button>
  );
}

/** Positioned transparent spans inside the unrotated page rotor; text stays selectable. */
export default function PdfTextLayer({
  layer,
  cssScale,
  selectable,
}: {
  layer: PageTextLayer;
  cssScale: number;
  selectable: boolean;
}) {
  if (layer.spans.length === 0) return null;
  const source = normalizeTextSource(layer.source);
  return (
    <div className={`pdf-text-layer${selectable ? "" : " is-inert"}`} data-source={source}>
      {layer.spans.map((span, i) => {
        const vertical = normalizeTextDir(span.dir) === "vertical";
        const style: CSSProperties = {
          left: `${span.bbox.x * cssScale}px`,
          top: `${span.bbox.y * cssScale}px`,
          fontSize: `${Math.max(1, span.fontSizePt * cssScale)}px`,
        };
        return (
          <span
            key={i}
            className={`pdf-text-span${vertical ? " is-vertical" : ""}`}
            style={style}
            data-dir={vertical ? "vertical" : "horizontal"}
          >
            {span.text}
          </span>
        );
      })}
    </div>
  );
}