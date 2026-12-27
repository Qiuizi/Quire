import { useEffect, useState } from "react";
import { ipc } from "../services/ipc";
import { pdfPageUrl } from "../services/assetProtocol";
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

/* ---------- 真实预览数据：有限并发加载 + 结果缓存 + 用完即释放后端文档引用 ---------- */

const MAX_PREVIEW_CACHE = 120;
const COVER_TAB = "lib-cover";
let activeLoads = 0;
const slotQueue: Array<() => void> = [];

async function withLoadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeLoads >= 4) {
    await new Promise<void>((resolve) => slotQueue.push(resolve));
  }
  activeLoads += 1;
  try {
    return await fn();
  } finally {
    activeLoads -= 1;
    const next = slotQueue.shift();
    if (next) next();
  }
}

const pdfCoverCache = new Map<string, string>();
const pdfCoverInflight = new Map<string, Promise<string>>();
const mdCoverCache = new Map<string, string[]>();
const mdCoverInflight = new Map<string, Promise<string[]>>();

function trimPdfCache(): void {
  while (pdfCoverCache.size >= MAX_PREVIEW_CACHE) {
    const oldest = pdfCoverCache.keys().next().value as string | undefined;
    if (!oldest) break;
    const url = pdfCoverCache.get(oldest);
    pdfCoverCache.delete(oldest);
    if (url) URL.revokeObjectURL(url);
  }
}

function loadPdfCover(item: LibraryItem): Promise<string> {
  const key = `${item.path}::${item.size}`;
  const hit = pdfCoverCache.get(key);
  if (hit) return Promise.resolve(hit);
  const inflight = pdfCoverInflight.get(key);
  if (inflight) return inflight;

  const p = withLoadSlot(async () => {
    const opened = await ipc.openDocument(item.path, COVER_TAB);
    try {
      if (opened.docId < 0) throw new Error("browser preview pdf");
      const url = pdfPageUrl({
        docId: opened.docId,
        rev: opened.rev,
        page: 0,
        scale: 0.45,
        rot: 0,
        gen: 1,
        fmt: "png",
        tab: COVER_TAB,
      });
      const res = await fetch(url);
      if (!res.ok) throw new Error(`cover bitmap HTTP ${res.status}`);
      const blob = await res.blob();
      trimPdfCache();
      const objUrl = URL.createObjectURL(blob);
      pdfCoverCache.set(key, objUrl);
      return objUrl;
    } finally {
      void ipc.releaseDocument(opened.docId, opened.rev, COVER_TAB).catch(() => undefined);
    }
  }).finally(() => {
    pdfCoverInflight.delete(key);
  });
  pdfCoverInflight.set(key, p);
  return p;
}

function toExcerptLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || /^```/.test(trimmed)) continue;
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;
    const clean = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
    if (!clean || (clean.startsWith("<") && clean.endsWith(">"))) continue;
    out.push(clean.length > 96 ? `${clean.slice(0, 96)}…` : clean);
    if (out.length >= 8) break;
  }
  return out;
}

function loadMdExcerpt(item: LibraryItem): Promise<string[]> {
  const key = `${item.path}::${item.size}`;
  const hit = mdCoverCache.get(key);
  if (hit) return Promise.resolve(hit);
  const inflight = mdCoverInflight.get(key);
  if (inflight) return inflight;

  const p = withLoadSlot(async () => {
    const opened = await ipc.openDocument(item.path, COVER_TAB);
    try {
      const decoded = await ipc.decodeTextDocument(opened.docId, opened.rev);
      const lines = toExcerptLines(decoded.text);
      if (mdCoverCache.size >= MAX_PREVIEW_CACHE) {
        const oldest = mdCoverCache.keys().next().value as string | undefined;
        if (oldest) mdCoverCache.delete(oldest);
      }
      mdCoverCache.set(key, lines);
      return lines;
    } finally {
      void ipc.releaseDocument(opened.docId, opened.rev, COVER_TAB).catch(() => undefined);
    }
  }).finally(() => {
    mdCoverInflight.delete(key);
  });
  mdCoverInflight.set(key, p);
  return p;
}

function PdfCoverArt({ item }: { item: LibraryItem }) {
  const cacheKey = `${item.path}::${item.size}`;
  const [src, setSrc] = useState<string | null>(() => pdfCoverCache.get(cacheKey) ?? null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const hit = pdfCoverCache.get(cacheKey);
    if (hit) {
      setSrc(hit);
      setReady(true);
      return;
    }
    let cancelled = false;
    setSrc(null);
    setReady(false);
    loadPdfCover(item)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        /* 保留柔和占位稿，不在卡片上刷错误 */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  return (
    <div className="cover-pdf-stage">
      <div className="cover-pdf-sheet">
        <span className="cover-pdf-pageno">1</span>
        <Lines widths={[92, 80, 88, 64, 90, 72, 84, 56]} />
      </div>
      {src ? (
        <img
          className={`cover-pdf-real${ready ? " is-ready" : ""}`}
          src={src}
          alt=""
          draggable={false}
          onLoad={() => setReady(true)}
        />
      ) : null}
    </div>
  );
}

function MdCoverArt({ item }: { item: LibraryItem }) {
  const cacheKey = `${item.path}::${item.size}`;
  const [lines, setLines] = useState<string[] | null>(() => mdCoverCache.get(cacheKey) ?? null);

  useEffect(() => {
    const hit = mdCoverCache.get(cacheKey);
    if (hit) {
      setLines(hit);
      return;
    }
    let cancelled = false;
    setLines(null);
    loadMdExcerpt(item)
      .then((ls) => {
        if (!cancelled && ls.length > 0) setLines(ls);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  if (lines && lines.length > 0) {
    return (
      <div className="cover-md-real">
        <div className="cover-md-lead">{lines[0]}</div>
        <p className="cover-md-body">{lines.slice(1, 5).join(" ")}</p>
      </div>
    );
  }
  return <Lines widths={[86, 100, 94, 72, 98, 88, 60]} />;
}

export default function Cover({ item, mini = false }: { item: LibraryItem; mini?: boolean }) {
  const kind = coverKind(item.kind);
  if (mini) {
    return (
      <div className="doc-cover is-mini" data-kind={kind} aria-hidden="true">
        <div className="cover-stripe" />
        <div className="cover-head">
          <span className="cover-badge">{LABELS[kind]}</span>
          <span className="cover-dot" />
        </div>
      </div>
    );
  }

  return (
    <div className="doc-cover" data-kind={kind} aria-hidden="true">
      <div className="cover-head">
        <span className="cover-badge">{LABELS[kind]}</span>
        <span className="cover-dot" />
      </div>
      <div className={`cover-art cover-art-${kind}`}>
        {kind === "pdf" ? (
          <PdfCoverArt item={item} />
        ) : kind === "md" ? (
          <MdCoverArt item={item} />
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
          <div className="cover-sheet-grid">
            {Array.from({ length: 24 }, (_, i) => (
              <span key={i} className={`cover-cell${[0, 1, 2, 3, 8, 9, 14, 19].includes(i) ? " filled" : ""}`} />
            ))}
          </div>
        ) : kind === "docx" ? (
          <>
            <div className="cover-doc-heading" />
            <Lines widths={[100, 92, 96, 84, 62, 98, 90, 74, 88, 52]} />
          </>
        ) : kind === "txt" ? (
          <Lines widths={[88, 96, 100, 70, 92, 98, 82, 60, 90, 76, 94, 44]} />
        ) : (
          <>
            <div className="cover-file-mark">?</div>
            <Lines widths={[70, 84, 56]} />
          </>
        )}
      </div>
    </div>
  );
}