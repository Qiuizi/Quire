import type { LibraryItem } from "./model";

export type CoverKind = "pdf" | "docx" | "pptx" | "xlsx" | "md" | "txt" | "unknown";

export function coverKind(kind: string): CoverKind {
  const k = kind.toLowerCase();
  if (k === "pdf" || k === "docx" || k === "pptx" || k === "xlsx") return k;
  if (k === "md" || k === "markdown") return "md";
  if (k === "txt" || k === "text") return "txt";
  return "unknown";
}

const LABELS: Record<CoverKind, string> = {
  pdf: "PDF",
  docx: "DOCX",
  pptx: "PPTX",
  xlsx: "XLSX",
  md: "MD",
  txt: "TXT",
  unknown: "FILE",
};

function Lines({ widths }: { widths: number[] }) {
  return (
    <div className="cover-lines" aria-hidden="true">
      {widths.map((w, i) => (
        <span key={i} className="cover-line" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

export default function Cover({ item, mini = false }: { item: LibraryItem; mini?: boolean }) {
  const kind = coverKind(item.kind);
  return (
    <div className={`doc-cover${mini ? " is-mini" : ""}`} data-kind={kind} aria-hidden="true">
      <div className="cover-stripe" />
      <div className="cover-head">
        <span className="cover-badge">{LABELS[kind]}</span>
        <span className="cover-dot" />
      </div>
      <div className={`cover-art cover-art-${kind}`}>
        {kind === "pdf" ? (
          <>
            <div className="cover-pdf-sheet">
              <span className="cover-pdf-pageno">1</span>
              <Lines widths={[92, 80, 88, 64, 90, 72, 84, 56]} />
            </div>
          </>
        ) : kind === "md" ? (
          <>
            <div className="cover-md-hash">#</div>
            <Lines widths={[86, 100, 94, 72, 98, 88, 60]} />
          </>
        ) : kind === "pptx" ? (
          <>
            <div className="cover-slide">
              <span className="cover-slide-no">01</span>
              <span className="cover-slide-bar" />
              <span className="cover-slide-bar short" />
            </div>
            <div className="cover-slide-dots">
              <i /><i /><i />
            </div>
          </>
        ) : kind === "xlsx" ? (
          <>
            <div className="cover-sheet-grid">
              {Array.from({ length: 24 }, (_, i) => (
                <span key={i} className={`cover-cell${[0, 1, 2, 3, 8, 9, 14, 19].includes(i) ? " filled" : ""}`} />
              ))}
            </div>
          </>
        ) : kind === "docx" ? (
          <>
            <div className="cover-doc-heading" />
            <Lines widths={[100, 92, 96, 84, 62, 98, 90, 74, 88, 52]} />
          </>
        ) : kind === "txt" ? (
          <>
            <Lines widths={[88, 96, 100, 70, 92, 98, 82, 60, 90, 76, 94, 44]} />
          </>
        ) : (
          <>
            <div className="cover-file-mark">?</div>
            <Lines widths={[70, 84, 56]} />
          </>
        )}
      </div>
      <div className="cover-foot">
        <span className="cover-title">{item.name}</span>
        <span className="cover-sub">{LABELS[kind]}</span>
      </div>
    </div>
  );
}