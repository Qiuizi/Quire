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
      <path d="M5 2.6h4.9l3.2 3.2v9.6a.9.9 0 0 1-.9.9H5a.9.9 0 0 1-.9-.9V3.5a.9.9 0 0 1 .9-.9Z" />
      <path d="M9.8 2.7v3.2h3.2" />
      <path d="M9 8.6v4M7 10.6h4" />
    </Svg>
  );
}

export function IconSparkles(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M8 2.4 9.35 6 13 7.4 9.35 8.8 8 12.4 6.65 8.8 3 7.4 6.65 6Z" />
      <path d="M13.6 10.8l.6 1.45 1.45.6-1.45.6-.6 1.45-.6-1.45-1.45-.6 1.45-.6Z" />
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

export function IconUpload(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M9 12V3.6M5.4 7.2 9 3.6l3.6 3.6" />
      <path d="M3.2 12.2v1.6a1 1 0 0 0 1 1h9.6a1 1 0 0 0 1-1v-1.6" />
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