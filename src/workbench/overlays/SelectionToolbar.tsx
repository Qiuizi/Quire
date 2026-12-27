import { useEffect, useState } from "react";
import type { AdapterRuntime, SelectionInfo } from "../../viewers/adapter";
import { toast } from "../../stores/notificationStore";
import { useWorkspace } from "../../stores/workspaceStore";

interface Floating {
  sel: SelectionInfo;
  top: number;
  left: number;
}

const COLORS: Array<{ id: "blue" | "amber" | "rose"; label: string }> = [
  { id: "blue", label: "蓝色高亮" },
  { id: "amber", label: "琥珀高亮" },
  { id: "rose", label: "玫红高亮" },
];

export default function SelectionToolbar({ tabId }: { tabId: string | null }) {
  const ws = useWorkspace();
  const rec = tabId ? ws.tabs.find((t) => t.id === tabId) : null;
  const adapter: AdapterRuntime | null = rec?.adapter ?? null;
  const [floating, setFloating] = useState<Floating | null>(null);

  useEffect(() => {
    setFloating(null);
    if (!adapter || !adapter.capabilities.selection || !adapter.capabilities.annotations) return;
    let timer = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const active = document.activeElement as HTMLElement | null;
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
          setFloating(null);
          return;
        }
        const sel = adapter.getSelection();
        if (!sel || !sel.text.trim() || sel.rects.length === 0) {
          setFloating(null);
          return;
        }
        const node = window.getSelection()?.anchorNode;
        const el = node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
        if (el?.closest(".wb-row1, .wb-row2, .wb-left, .wb-right, .wb-toasts, .wb-dialog, .wb-findbar, .wb-modal-backdrop")) {
          setFloating(null);
          return;
        }
        const r = sel.rects[0];
        if (!r || (r.width === 0 && r.height === 0)) {
          setFloating(null);
          return;
        }
        setFloating({
          sel,
          top: Math.max(8, r.top - 46),
          left: Math.min(window.innerWidth - 110, Math.max(110, r.left + r.width / 2)),
        });
      }, 0);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest(".wb-sel-toolbar")) return;
      setFloating(null);
    };
    document.addEventListener("mouseup", refresh);
    document.addEventListener("keyup", refresh);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseup", refresh);
      document.removeEventListener("keyup", refresh);
      document.removeEventListener("mousedown", onDown);
    };
  }, [adapter]);

  if (!floating || !adapter) return null;
  const { sel } = floating;

  const add = (kind: "highlight" | "note", color: "blue" | "amber" | "rose") => {
    window.getSelection()?.removeAllRanges();
    setFloating(null);
    void adapter.annotations
      .add({ kind, color, quote: sel.text.trim(), note: "", page: sel.page, anchor: sel.anchor })
      .then(() => toast(kind === "note" ? "已添加批注笔记" : "已添加高亮"))
      .catch(() => toast("添加批注失败"));
  };

  return (
    <div
      className="wb-sel-toolbar"
      role="toolbar"
      aria-label="选区批注"
      style={{ top: `${floating.top}px`, left: `${floating.left}px` }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {COLORS.map((c) => (
        <button
          key={c.id}
          type="button"
          className={`wb-sel-color ann-${c.id}`}
          title={c.label}
          aria-label={c.label}
          onClick={() => add("highlight", c.id)}
        />
      ))}
      <span className="wb-sel-sep" />
      <button type="button" className="wb-sel-note" onClick={() => add("note", "blue")}>
        笔记
      </button>
    </div>
  );
}