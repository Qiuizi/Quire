import { useEffect, useRef, useState, type CSSProperties } from "react";

export interface AnnotationNoteCardProps {
  initialNote: string;
  title?: string;
  style?: CSSProperties;
  onSave: (note: string) => void | Promise<void>;
  onCancel: () => void;
}

/** M2 note editor for a highlight (liquid glass, 280px). Ctrl+Enter saves, Esc cancels. */
export default function AnnotationNoteCard({ initialNote, title = "批注", style, onSave, onCancel }: AnnotationNoteCardProps) {
  const [value, setValue] = useState(initialNote);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  const submit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave(value);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wb-note-card glass" style={style} role="dialog" aria-label={title} onPointerDown={(e) => e.stopPropagation()}>
      <div className="wb-note-card-title">{title}</div>
      <textarea
        ref={ref}
        className="wb-note-card-input"
        placeholder="写点想法…"
        rows={3}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            void submit();
          }
        }}
      />
      <div className="wb-note-card-foot">
        <span className="wb-note-card-hint">Ctrl+Enter 保存 · Esc 取消</span>
        <div className="wb-note-card-actions">
          <button type="button" className="wb-note-btn" onClick={onCancel} disabled={saving}>
            取消
          </button>
          <button type="button" className="wb-note-btn is-primary" onClick={() => void submit()} disabled={saving}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}