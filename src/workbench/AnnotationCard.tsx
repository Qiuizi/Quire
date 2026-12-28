import { useEffect, useRef, useState } from "react";
import type { Annotation } from "../viewers/adapter";
import { IconNote, IconTrash } from "../components/icons";
import { formatAnnotationTime } from "./annotations/filter";

const KIND_LABEL: Record<Annotation["kind"], string> = { highlight: "高亮", underline: "下划线", note: "批注", strikeout: "删除线" };

export interface AnnotationCardProps {
  a: Annotation;
  onLocate(a: Annotation): void;
  onDelete(a: Annotation): void;
  onSaveNote(a: Annotation, note: string): Promise<boolean>;
}

/** M2 annotation inspector card: 3px color bar, quote, note, orphan state, inline note edit, locate & delete. */
export default function AnnotationCard({ a, onLocate, onDelete, onSaveNote }: AnnotationCardProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(a.note ?? "");
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) setValue(a.note ?? "");
  }, [a.note, editing]);

  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      const len = ref.current.value.length;
      ref.current.setSelectionRange(len, len);
    }
  }, [editing]);

  const submit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await onSaveNote(a, value);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <article
      className={`ann-card ann-${a.color}${a.orphaned ? " is-orphaned" : ""}`}
      data-ann-id={a.id}
      tabIndex={0}
      role="button"
      aria-label={`定位到摘录：${a.quote.slice(0, 30)}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button, textarea")) return;
        if (!editing) onLocate(a);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !editing && e.target === e.currentTarget) onLocate(a);
      }}
    >
      <span className="ann-card-bar" aria-hidden="true" />
      <div className="ann-card-main">
        <div className="ann-card-meta">
          <span className={`ann-card-dot dot-${a.color}`} aria-hidden="true" />
          <span className="ann-card-kind">{KIND_LABEL[a.kind] ?? "高亮"}</span>
          {a.orphaned ? (
            <span className="ann-card-badge is-orphan" title="原文已变更，无法定位">
              原文已变更，无法定位
            </span>
          ) : a.anchorState === "reanchored" ? (
            <span className="ann-card-badge" title="已按原文重新定位">
              已重新定位
            </span>
          ) : null}
          <span className="ann-card-time">{formatAnnotationTime(a.updatedAt || a.createdAt)}</span>
          {!editing ? (
            <span className="ann-card-actions">
              <button
                type="button"
                className="ann-card-act"
                title="编辑批注"
                aria-label="编辑批注"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(true);
                }}
              >
                <IconNote size={13} />
              </button>
              <button
                type="button"
                className="ann-card-act is-danger"
                title="删除"
                aria-label="删除"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(a);
                }}
              >
                <IconTrash size={13} />
              </button>
            </span>
          ) : null}
        </div>
        <blockquote className={`ann-card-quote${a.kind === "strikeout" ? " is-strikeout" : ""}`} data-ann-kind={a.kind}>{a.quote}</blockquote>
        {editing ? (
          <div className="ann-card-edit">
            <textarea
              ref={ref}
              className="ann-card-textarea"
              rows={3}
              value={value}
              placeholder="写点想法…"
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditing(false);
                  setValue(a.note ?? "");
                } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  void submit();
                }
              }}
            />
            <div className="ann-card-edit-foot">
              <span className="ann-card-edit-hint">Ctrl+Enter 保存</span>
              <button
                type="button"
                className="ann-card-btn"
                onClick={() => {
                  setEditing(false);
                  setValue(a.note ?? "");
                }}
                disabled={saving}
              >
                取消
              </button>
              <button type="button" className="ann-card-btn is-primary" onClick={() => void submit()} disabled={saving}>
                保存
              </button>
            </div>
          </div>
        ) : a.note ? (
          <p className="ann-card-note">{a.note}</p>
        ) : null}
      </div>
    </article>
  );
}