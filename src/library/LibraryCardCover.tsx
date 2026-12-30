import { useEffect, useState } from "react";
import type { LibraryPreview } from "../services/contractM3";
import { resolveImageSrc } from "../services/assetProtocol";

/**
 * 3:4 cover differentiation backed by real `library_preview` data:
 * EPUB cover (with graceful title/author fallback) + spine shadow; CSV grid; code monospace micro preview.
 */
export default function LibraryCardCover({ preview, title, kind }: { preview: LibraryPreview | null; title: string; kind: string }) {
  const k = preview?.kind ?? kind;
  const [coverFailed, setCoverFailed] = useState(false);
  const coverUrl = preview?.coverUrl ?? null;
  useEffect(() => { setCoverFailed(false); }, [coverUrl]);

  if (k === "image") {
    const fmt = (title.split(".").pop() ?? "IMG").toUpperCase().replace("JPEG", "JPG");
    const imageSrc = coverUrl ? resolveImageSrc(coverUrl) : null;
    return (
      <div className="m3-cover m3-cover-image" data-kind="image" data-has-cover={imageSrc ? "true" : "false"}>
        {imageSrc && !coverFailed ? <img className="m3-image-cover-img" src={imageSrc} alt={title} style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={() => setCoverFailed(true)} /> : <div className="m3-image-cover-fallback">IMG</div>}
        <span className="m3-cover-badge">{fmt}</span>
      </div>
    );
  }
  if (k === "epub") {
    const displayTitle = preview?.title?.trim() || title;
    const authors = (preview?.authors ?? []).map((a) => a.trim()).filter(Boolean);
    const showCover = Boolean(coverUrl) && !coverFailed;
    return (
      <div className="m3-cover m3-cover-epub" data-kind="epub" data-has-cover={showCover ? "true" : "false"}>
        {showCover ? (
          <img
            className="m3-epub-cover-img"
            src={coverUrl!}
            alt={displayTitle}
            onError={() => setCoverFailed(true)}
          />
        ) : (
          <div className="m3-epub-cover-fallback">
            <strong>{displayTitle}</strong>
            <span>{authors.length ? authors.join("、") : "未知作者"}</span>
          </div>
        )}
        {showCover && authors.length ? (
          <div className="m3-epub-cover-byline" title={authors.join("、")}>{authors.join("、")}</div>
        ) : null}
        <span className="m3-epub-spine-shadow" aria-hidden="true" />
      </div>
    );
  }
  if (k === "csv" || k === "tsv") {
    const hasPreview = Boolean(preview?.rows?.length);
    const rows = hasPreview
      ? preview!.rows.slice(0, 4)
      : [["", "", ""], ["", "", ""], ["", "", ""]];
    return (
      <div className="m3-cover m3-cover-csv" data-kind="csv" data-has-preview={hasPreview ? "true" : "false"}>
        <div className="m3-csv-skeleton">
          {rows.map((r, i) => (
            <div key={i} className="m3-csv-srow">
              {Array.from({ length: 3 }, (_, j) => (
                <span key={j} title={r[j] ?? ""}>{r[j] ?? ""}</span>
              ))}
            </div>
          ))}
        </div>
        <span className="m3-cover-badge">{k === "tsv" ? "TSV" : "CSV"}</span>
      </div>
    );
  }
  if (k === "code") {
    const hasPreview = Boolean(preview?.lines?.length);
    const lines = hasPreview ? preview!.lines.slice(0, 5) : ["", "", "", ""];
    return (
      <div className="m3-cover m3-cover-code" data-kind="code" data-has-preview={hasPreview ? "true" : "false"}>
        <div className="m3-code-mini">
          {lines.map((line, i) => (
            <div key={i} className="m3-code-mini-line">
              <span>{i + 1}</span>
              <code>{line.slice(0, 30)}</code>
            </div>
          ))}
        </div>
        <span className="m3-cover-badge">{preview?.language || "CODE"}</span>
      </div>
    );
  }
  return (
    <div className="m3-cover" data-kind={k}>
      <span className="m3-cover-fallback">{title.slice(0, 1)}</span>
    </div>
  );
}
