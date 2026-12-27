/**
 * Quire 折页标志：翻开的书与折纸翅膀结合的三片折面。
 * 颜色由主题 CSS 变量控制，日间回退值见下；夜间主界面会覆盖为
 * #C9B2FF / #A585FF / #7C5CE0。
 */
export default function Logo({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 28"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* 左翼 / 左页 */}
      <path fill="var(--logo-face-1, var(--accent-primary))" d="M3 5.5 L14.6 9 L14.6 20.5 L3 17 Z" />
      {/* 中脊折面 */}
      <path fill="var(--logo-face-2, var(--accent-hover))" d="M14.6 9 L17.4 9 L16 23.5 L14.6 20.5 Z" />
      {/* 右翼 / 右页 */}
      <path fill="var(--logo-face-3, var(--accent-pressed))" d="M17.4 9 L29 5.5 L29 17 L16 23.5 Z" />
    </svg>
  );
}
