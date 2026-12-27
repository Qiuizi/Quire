import { useEffect, useState } from "react";
import type { AdapterRuntime, Annotation } from "../viewers/adapter";
import { IconClose } from "../components/icons";

const KIND_LABEL: Record<Annotation["kind"], string> = {
  highlight: "高亮",
  underline: "下划线",
  note: "笔记",
};

export default function AnnotationInspector({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const [list, setList] = useState<Annotation[]>([]);
  const [version, setVersion] = useState(0);

  useEffect(() => adapter.subscribe(() => setVersion((v) => v + 1)), [adapter]);
  useEffect(() => {
    let cancelled = false;
    if (!adapter.capabilities.annotations) {
      setList([]);
      return;
    }
    adapter.annotations
      .list()
      .then((items) => {
        if (!cancelled) setList(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [adapter, version]);

  if (!adapter.capabilities.annotations) {
    return <div className="insp-empty">此文档不支持批注</div>;
  }
  if (list.length === 0) {
    return (
      <div className="insp-empty">
        还没有批注
        <small>在文档中选中文字，即可添加高亮与笔记</small>
      </div>
    );
  }
  const sorted = [...list].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.createdAt.localeCompare(b.createdAt));

  return (
    <div className="insp-body ann-insp">
      {sorted.map((a) => (
        <AnnotationCard key={a.id} a={a} tabId={tabId} adapter={adapter} />
      ))}
    </div>
  );
}

function AnnotationCard({
  a,
  adapter,
}: {
  a: Annotation;
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const [note, setNote] = useState(a.note ?? "");

  return (
    <div className="ann-card">
      <div className="ann-card-head">
        <span className={`ann-dot ann-${a.color}`} aria-hidden="true" />
        <span className="ann-kind">{KIND_LABEL[a.kind]}</span>
        {a.page != null ? (
          <button type="button" className="ann-page link-btn" onClick={() => adapter.goToPage(a.page!)}>
            第 {a.page + 1} 页
          </button>
        ) : null}
        <button
          type="button"
          className="ann-del"
          title="删除批注"
          aria-label="删除批注"
          onClick={() => void adapter.annotations.remove(a.id).catch(() => undefined)}
        >
          <IconClose size={11} />
        </button>
      </div>
      {a.quote ? <blockquote className="ann-card-quote">{a.quote}</blockquote> : null}
      <textarea
        className="ann-card-note"
        rows={2}
        placeholder="添加笔记…"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => {
          const next = note.trim();
          if (next !== (a.note ?? "")) {
            void adapter.annotations.update(a.id, { note: next }).catch(() => undefined);
          }
        }}
      />
    </div>
  );
}