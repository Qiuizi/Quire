import { useEffect, useRef, type ReactNode, type RefObject } from "react";

type PopupShellProps = {
  open: boolean;
  /** 关闭浮层；refocus 为 true 时把焦点还给触发按钮。 */
  onClose: (refocus?: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  panelId: string;
  role: "dialog" | "menu";
  align?: "right" | "left";
  className?: string;
  children: ReactNode;
};

/**
 * 工具行右侧的浮层外壳（偏好 popover / 更多菜单共用）：
 * 点击外部或 Esc 关闭，关闭后焦点还回触发按钮；浮层自身点击不冒泡关闭。
 */
export function PopupShell({
  open,
  onClose,
  triggerRef,
  panelId,
  role,
  align = "right",
  className,
  children,
}: PopupShellProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if (triggerRef.current?.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose, triggerRef]);

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      id={panelId}
      role={role}
      className={`popup-panel ${align === "right" ? "align-right" : "align-left"} ${className ?? ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}
