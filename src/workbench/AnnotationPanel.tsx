import { useEffect, useState } from "react";
import type { AdapterRuntime, Annotation } from "../viewers/adapter";
import { IconClose } from "../components/icons";
import { useTabView } from "../stores/viewerStore";

const KIND_LABEL: Record<Annotation["kind"], string> = {
  highlight: "高亮",
  underline: "下划线",
  note: "笔记",
};

export default function AnnotationPanel({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const view = useTabView(tabId);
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
    return <div className="wb-drawer-empty">此文档不支持批注</div>;
  }
  if (list.length === 0) {
    return (
      <div className="wb-drawer-empty">
        还没有批注
        <small>选中文本后可添加高亮</small>
      </div>
    );
  }

  const sorted = [...list].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.createdAt.localeCompare(b.createdAt));
  const remove = (id: string) => {
    void adapter.annotations.remove(id).catch(() => undefined);
  };

  return (
    <div className="ann-panel">
      {sorted.map((a) => {
        const active = a.page != null && a.page === view.page;
        return (
          <div
            key={a.id}
            className={`ann-item${active ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => {
              if (a.page != null) adapter.goToPage(a.page);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && a.page != null) adapter.goToPage(a.page);
            }}
          >
            <div className="ann-item-top">
              <span className={`ann-dot ann-${a.color}`} aria-hidden="true" />
              <span className="ann-kind">{KIND_LABEL[a.kind]}</span>
              {a.page != null ? <span className="ann-page">第 {a.page + 1} 页</span> : null}
              <button
                type="button"
                className="ann-del"
                title="删除批注"
                aria-label="删除批注"
                onClick={(e) => {
                  e.stopPropagation();
                  remove(a.id);
                }}
              >
                <IconClose size={11} />
              </button>
            </div>
            {a.quote ? <div className="ann-quote">“{a.quote}”</div> : null}
            {a.note ? <div className="ann-note">{a.note}</div> : null}
          </div>
        );
      })}
    </div>
  );
}