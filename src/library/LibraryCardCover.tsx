import type { LibraryPreview } from "../services/contractM3";

/** 3:4 cover differentiation: EPUB real cover + spine shadow; CSV grid + badge; code monospace micro preview. */
export default function LibraryCardCover({ preview, title, kind }: { preview: LibraryPreview | null; title: string; kind: string }) {
  const k = preview?.kind ?? kind;
  if (k === "epub") {
    return (
      <div className="m3-cover m3-cover-epub" data-kind="epub">
        {preview?.coverUrl ? (
          <img className="m3-epub-cover-img" src={preview.coverUrl} alt={preview.title ?? title} />
        ) : (
          <div className="m3-epub-cover-fallback">
            <strong>{preview?.title ?? title}</strong>
            <span>{preview?.authors?.join("、") ?? "未知作者"}</span>
          </div>
        )}
        <span className="m3-epub-spine-shadow" aria-hidden="true" />
      </div>
    );
  }
  if (k === "csv" || k === "tsv") {
    const rows = preview?.rows?.slice(0, 4) ?? [["", "", ""], ["", "", ""], ["", "", ""]];
    return (
      <div className="m3-cover m3-cover-csv" data-kind="csv">
        <div className="m3-csv-skeleton">
          {rows.map((r, i) => <div key={i} className="m3-csv-srow">{Array.from({ length: 3 }, (_, j) => <span key={j}>{r[j] ?? ""}</span>)}</div>)}
        </div>
        <span className="m3-cover-badge">CSV</span>
      </div>
    );
  }
  if (k === "code") {
    const lines = preview?.lines?.slice(0, 5) ?? ["", "", "", ""];
    return (
      <div className="m3-cover m3-cover-code" data-kind="code">
        <div className="m3-code-mini">
          {lines.map((line, i) => <div key={i} className="m3-code-mini-line"><span>{i + 1}</span><code>{line.slice(0, 26)}</code></div>)}
        </div>
        <span className="m3-cover-badge">{preview?.language ?? "CODE"}</span>
      </div>
    );
  }
  return (
    <div className="m3-cover" data-kind={k}>
      <span className="m3-cover-fallback">{title.slice(0, 1)}</span>
    </div>
  );
}