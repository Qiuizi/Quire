import type { CSSProperties } from "react";

type IconProps = { size?: number; className?: string; style?: CSSProperties };

function Svg({
  size = 18,
  className,
  style,
  children,
  strokeWidth = 1.6,
}: IconProps & { children: React.ReactNode; strokeWidth?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconHome(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.8 8.6 9 3.2l6.2 5.4" />
      <path d="M4.3 7.6v6.4a.9.9 0 0 0 .9.9h2.5v-3.6h2.6v3.6h2.5a.9.9 0 0 0 .9-.9V7.6" />
    </Svg>
  );
}

export function IconSidebar(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="2.4" y="3" width="13.2" height="12" rx="1.6" />
      <path d="M6.6 3v12" />
    </Svg>
  );
}

export function IconOutline(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M6.5 4.5h8.2M6.5 9h8.2M6.5 13.5h5.4" />
      <circle cx="3.4" cy="4.5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.4" cy="9" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.4" cy="13.5" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconOpenFile(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.6 5.2a1 1 0 0 1 1-1h3.3l1.6 1.7h6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1Z" />
      <path d="M9 9v4M7 11h4" />
    </Svg>
  );
}

export function IconFolder(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.6 5.2a1 1 0 0 1 1-1h3.3l1.6 1.7h6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1Z" />
    </Svg>
  );
}

export function IconSearch(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8" cy="8" r="4.8" />
      <path d="m11.7 11.7 3.4 3.4" />
    </Svg>
  );
}

export function IconSettings(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.9}>
      <g transform="scale(0.75)">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </g>
    </Svg>
  );
}

export function IconSparkles(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M8 2.4 9.35 6 13 7.4 9.35 8.8 8 12.4 6.65 8.8 3 7.4 6.65 6Z" />
    </Svg>
  );
}

export function IconMinus(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.4}>
      <path d="M4 9h10" />
    </Svg>
  );
}

export function IconPlus(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.4}>
      <path d="M9 4v10M4 9h10" />
    </Svg>
  );
}

export function IconCheck(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={2}>
      <path d="M3.6 9.4 7.4 13l7-8" />
    </Svg>
  );
}

export function IconClose(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.7}>
      <path d="M4.2 4.2l9.6 9.6M13.8 4.2l-9.6 9.6" />
    </Svg>
  );
}

export function IconArrowRight(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 9h11.4M10 4.4 14.6 9 10 13.6" />
    </Svg>
  );
}

export function IconArrowLeft(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M15 9H3.6M8 4.4 3.4 9 8 13.6" />
    </Svg>
  );
}

export function IconChevronUp(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.8}>
      <path d="m4.5 11.2 4.5-4.4 4.5 4.4" />
    </Svg>
  );
}

export function IconChevronDown(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.8}>
      <path d="m4.5 6.8 4.5 4.4 4.5-4.4" />
    </Svg>
  );
}

export function IconUpload(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M9 12V3.6M5.4 7.2 9 3.6l3.6 3.6" />
      <path d="M3.2 12.2v1.6a1 1 0 0 0 1 1h9.6a1 1 0 0 0 1-1v-1.6" />
    </Svg>
  );
}

export function IconRefresh(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M14.2 9a5.2 5.2 0 1 1-1.5-3.7" />
      <path d="M14.4 3.2v2.9h-2.9" />
    </Svg>
  );
}

export function IconAlert(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M9 2.8 15.8 14.4H2.2Z" />
      <path d="M9 7.2v3.4M9 12.7v.2" />
    </Svg>
  );
}

export function IconExternal(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M7.4 4H4.2a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1H13a1 1 0 0 0 1-1v-3.2" />
      <path d="M9.6 3.4h5v5M14.2 3.8 8 10" />
    </Svg>
  );
}

export function IconInfo(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="9" cy="9" r="6.4" />
      <path d="M9 8.2v4M9 5.6v.2" />
    </Svg>
  );
}

/** Windows 四格标志（实心） */
export function IconWin(p: IconProps) {
  const size = p.size ?? 14;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true" style={p.style}>
      <rect x="0.5" y="0.5" width="5.9" height="5.9" rx="1" />
      <rect x="7.6" y="0.5" width="5.9" height="5.9" rx="1" />
      <rect x="0.5" y="7.6" width="5.9" height="5.9" rx="1" />
      <rect x="7.6" y="7.6" width="5.9" height="5.9" rx="1" />
    </svg>
  );
}

/* ---- 无边框标题栏的窗口控制按钮图标（10px 细线） ---- */

export function IconWinMin(p: IconProps) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={p.className}>
      <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

export function IconWinMax(p: IconProps) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" className={p.className}>
      <rect x="0.5" y="0.5" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

export function IconWinClose(p: IconProps) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={p.className}>
      <path d="M0.6 0.6l8.8 8.8M9.4 0.6 0.6 9.4" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

/* ---- 日夜主题版新增：导航、收藏、书签、主题、视图图标（统一 18 网格 / 1.6 线宽） ---- */

export function IconMoon(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M14.8 10.9A6 6 0 0 1 7.1 3.2a6.2 6.2 0 1 0 7.7 7.7Z" />
    </Svg>
  );
}

export function IconSun(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <circle cx="9" cy="9" r="3.1" />
      <path d="M9 2.1v1.6M9 14.3v1.6M2.1 9h1.6M14.3 9h1.6M4.1 4.1l1.2 1.2M12.7 12.7l1.2 1.2M13.9 4.1l-1.2 1.2M5.3 12.7l-1.2 1.2" />
    </Svg>
  );
}

export function IconBookmark(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M5 2.8h8a.9.9 0 0 1 .9.9v11.4L9 12.4l-4.9 2.7V3.7a.9.9 0 0 1 .9-.9Z" />
    </Svg>
  );
}

export function IconBookmarkFilled(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M5 2.8h8a.9.9 0 0 1 .9.9v11.4L9 12.4l-4.9 2.7V3.7a.9.9 0 0 1 .9-.9Z" fill="currentColor" />
    </Svg>
  );
}

export function IconStar(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.5}>
      <path d="m9 2.6 1.95 3.95 4.35.63-3.15 3.07.74 4.34L9 12.54l-3.89 2.05.74-4.34L2.7 7.18l4.35-.63Z" />
    </Svg>
  );
}

export function IconStarFilled(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.5}>
      <path d="m9 2.6 1.95 3.95 4.35.63-3.15 3.07.74 4.34L9 12.54l-3.89 2.05.74-4.34L2.7 7.18l4.35-.63Z" fill="currentColor" />
    </Svg>
  );
}

export function IconList(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M6.4 4.6h9M6.4 9h9M6.4 13.4h9" />
      <circle cx="3.2" cy="4.6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="9" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="13.4" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconGrid(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <rect x="2.8" y="2.8" width="5" height="5" rx="1.1" />
      <rect x="10.2" y="2.8" width="5" height="5" rx="1.1" />
      <rect x="2.8" y="10.2" width="5" height="5" rx="1.1" />
      <rect x="10.2" y="10.2" width="5" height="5" rx="1.1" />
    </Svg>
  );
}

export function IconMore(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <circle cx="4" cy="9" r="1" fill="currentColor" stroke="none" />
      <circle cx="9" cy="9" r="1" fill="currentColor" stroke="none" />
      <circle cx="14" cy="9" r="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconChevronsLeft(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.7}>
      <path d="m8.6 4.4-4.4 4.6 4.4 4.6M13.6 4.4 9.2 9l4.4 4.6" />
    </Svg>
  );
}

export function IconChevronsRight(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.7}>
      <path d="m9.4 4.4 4.4 4.6-4.4 4.6M4.4 4.4 8.8 9l-4.4 4.6" />
    </Svg>
  );
}

export function IconChevronLeft(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.8}>
      <path d="m11.2 4.4-4.6 4.6 4.6 4.6" />
    </Svg>
  );
}

export function IconChevronRight(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.8}>
      <path d="m6.8 4.4 4.6 4.6-4.6 4.6" />
    </Svg>
  );
}

export function IconClock(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <circle cx="9" cy="9" r="6.3" />
      <path d="M9 5.4V9l2.4 1.5" />
    </Svg>
  );
}

export function IconFolderOpen(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M2.4 5.1a1 1 0 0 1 1-1h3.2l1.5 1.6h5.2a1 1 0 0 1 1 1v.9" />
      <path d="M2.4 6.2v7.3a.8.8 0 0 0 .8.8h10.4a.8.8 0 0 0 .78-.62l1.1-5.1a.6.6 0 0 0-.58-.74H5.1a.8.8 0 0 0-.78.62L2.4 13" />
    </Svg>
  );
}

export function IconInfoCircle(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <circle cx="9" cy="9" r="6.3" />
      <path d="M9 8.2v4M9 5.5v.2" />
    </Svg>
  );
}

export function IconEye(p: IconProps) {
  return (
    <Svg {...p} strokeWidth={1.6}>
      <path d="M1.8 9S4.4 4.2 9 4.2 16.2 9 16.2 9 13.6 13.8 9 13.8 1.8 9 1.8 9Z" />
      <circle cx="9" cy="9" r="2.1" />
    </Svg>
  );
}

/* ---------------- M2 icons ---------------- */

export function IconCopy(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="6.2" y="6.2" width="8.2" height="8.6" rx="1.6" />
      <path d="M11.8 6.2V4.6a1.4 1.4 0 0 0-1.4-1.4H4.6a1.4 1.4 0 0 0-1.4 1.4v5.2a1.4 1.4 0 0 0 1.4 1.4h1.6" />
    </Svg>
  );
}

export function IconTrash(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.6 5.2h10.8M7.2 5.2V3.9h3.6v1.3M5.1 5.2l.6 8.3a1.2 1.2 0 0 0 1.2 1.1h4.2a1.2 1.2 0 0 0 1.2-1.1l.6-8.3M7.6 7.6v4.4M10.4 7.6v4.4" />
    </Svg>
  );
}

export function IconNote(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3.4 13.8l.7-2.9 7.4-7.4a1.35 1.35 0 0 1 1.9 0l1.1 1.1a1.35 1.35 0 0 1 0 1.9l-7.4 7.4-3.1.5z" />
      <path d="M10.4 4.6l3 3" />
    </Svg>
  );
}

export function IconHighlighter(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M4.2 10.6l5.9-5.9 2.9 2.9-5.9 5.9H4.2v-2.9z" />
      <path d="M8.4 13.5h6" />
    </Svg>
  );
}

export function IconSnowflake(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M9 2.6v12.8M3.4 5.8l11.2 6.4M14.6 5.8L3.4 12.2M7.2 3.7L9 5.5l1.8-1.8M7.2 14.3L9 12.5l1.8 1.8" />
    </Svg>
  );
}

export function IconSlide(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="2.4" y="3.8" width="13.2" height="8.6" rx="1.4" />
      <path d="M9 12.4v2.2M6.4 15h5.2" />
    </Svg>
  );
}

export function IconSheet(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="3" y="3" width="12" height="12" rx="1.6" />
      <path d="M3 7.4h12M3 11h12M7.2 3v12M11 3v12" />
    </Svg>
  );
}

export function IconCommand(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M7.2 3.6a1.7 1.7 0 1 0 0 3.4h3.6a1.7 1.7 0 1 0 0-3.4v3.6a1.7 1.7 0 1 0 3.4 0H10.8v3.6a1.7 1.7 0 1 0 3.4 0v-3.6a1.7 1.7 0 1 0-3.4 0v3.6H7.2v3.6a1.7 1.7 0 1 0 0-3.6" />
    </Svg>
  );
}