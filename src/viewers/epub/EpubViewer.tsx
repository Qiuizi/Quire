import { useEffect, useState, type CSSProperties } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { useAppearance } from "../../stores/appearanceStore";
import type { EpubAdapter } from "./EpubAdapter";
import type { Annotation } from "../adapter";

/** M3-A EPUB reader: isolated quire-asset iframe with 4 paper tints, dark inversion and Aa typography. */
export default function EpubViewer() {
  const adapter = useCurrentAdapter() as EpubAdapter;
  const appearance = useAppearance();
  const [, force] = useState(0);
  const [spineIndex, setSpineIndex] = useState(adapter.chapterIndex);
  const [text, setText] = useState("");
  const [anns, setAnns] = useState<Annotation[]>([]);

  useEffect(() => adapter.subscribe(() => force((n) => n + 1)), [adapter]);
  useEffect(() => {
    let alive = true;
    void adapter.loadChapter(spineIndex).then((t) => { if (alive) setText(t); });
    return () => { alive = false; };
  }, [adapter, spineIndex]);
  useEffect(() => {
    void adapter.annotations.list().then(setAnns).catch(() => setAnns([]));
  }, [adapter, spineIndex]);

  const book = adapter.book;
  if (!book) return <div className="epub-loading">正在打开 EPUB…</div>;
  const item = book.spine[spineIndex];
  const warnings = book.warnings.filter((w) => /obfuscat/i.test(w));
  return (
    <div
      className="epub-viewer"
      data-paper={appearance.paper}
      data-epub-version={book.epubVersion}
      style={{ "--reading-size": `${appearance.fontSize}px`, "--reading-line-height": String(appearance.lineHeight) } as CSSProperties}
    >
      {warnings.length ? (
        <div className="epub-warning" role="status">此 EPUB 含字体混淆（fontObfuscation），部分章节字体可能回退。</div>
      ) : null}
      <div className="epub-stage">
        {item ? (
          <iframe
            key={item.spineIndex}
            className="epub-frame"
            title={item.title ?? `章节 ${spineIndex + 1}`}
            src={item.url}
            sandbox="allow-same-origin allow-scripts"
          />
        ) : (
          <div className="epub-empty">本书没有可显示的章节。</div>
        )}
        {text ? <div className="epub-chapter-text" hidden aria-hidden="true">{text}</div> : null}
        <div className="epub-marks" aria-hidden="true">
          {anns.filter((a) => {
            const an = a.anchor as { kind?: string; spineIndex?: number } | null;
            return an?.kind === "epub" && an.spineIndex === spineIndex;
          }).map((a) => (
            <span key={a.id} className={`epub-mark epub-mark-${a.kind}`} data-color={a.color} title={a.quote} />
          ))}
        </div>
      </div>
      <div className="epub-foot">
        <button type="button" disabled={spineIndex <= 0} onClick={() => setSpineIndex((i) => Math.max(0, i - 1))}>上一章</button>
        <span>{spineIndex + 1} / {book.spine.length}</span>
        <button type="button" disabled={spineIndex >= book.spine.length - 1} onClick={() => setSpineIndex((i) => Math.min(book.spine.length - 1, i + 1))}>下一章</button>
      </div>
    </div>
  );
}