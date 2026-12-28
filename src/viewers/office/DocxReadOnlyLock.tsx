import { useState, type ReactNode } from "react";

/** M3-C complex DOCX node: 1px dashed lock frame + 10px corner lock, content still selectable/copyable. */
export default function DocxReadOnlyLock({ children, onBlocked }: { children: ReactNode; onBlocked?: () => void }) {
  const [hint, setHint] = useState(false);
  const show = () => {
    setHint(true);
    onBlocked?.();
    window.setTimeout(() => setHint(false), 2600);
  };
  return (
    <div
      className="m3-docx-lock"
      data-readonly="true"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete" || e.key === "Enter") {
          e.preventDefault();
          show();
        }
      }}
      onPaste={(e) => { e.preventDefault(); show(); }}
      onCut={(e) => { e.preventDefault(); show(); }}
    >
      <span className="m3-docx-lock-corner" aria-hidden="true">🔒</span>
      {children}
      {hint ? <span className="m3-docx-lock-hint glass" role="status">此区域包含复杂排版对象，为保护原件已设为只读，导出时将完整保留</span> : null}
    </div>
  );
}