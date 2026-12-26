import { useEffect, useRef, useState, type ReactNode } from "react";

export interface HomeMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * 首页通用下拉菜单：触发器 + 菜单浮层。
 * - 支持 Esc 关闭、点击外部关闭；关闭后焦点还原到触发器；
 * - 菜单 role="menu"，条目 role="menuitem"。
 */
export function HomeMenu({
  trigger,
  items,
  align = "right",
  ariaLabel,
  triggerClassName,
}: {
  trigger: ReactNode;
  items: HomeMenuItem[];
  align?: "left" | "right";
  ariaLabel: string;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) triggerRef.current?.focus();
  }, [open]);

  return (
    <div className="home-menu-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`icon-btn home-menu-trigger ${triggerClassName ?? ""}`}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {trigger}
      </button>
      {open ? (
        <div
          className={`menu home-menu ${align === "right" ? "align-right" : "align-left"}`}
          role="menu"
        >
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              className={`menu-item ${it.danger ? "danger" : ""}`}
              disabled={it.disabled}
              onClick={(e) => {
                e.stopPropagation();
                close();
                it.onClick();
              }}
            >
              {it.icon}
              <span>{it.label}</span>
              {it.hint ? <span className="mi-hint">{it.hint}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
