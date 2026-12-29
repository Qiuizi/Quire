import { useResolvedTheme } from "../stores/appearanceStore";

/**
 * Quire 定稿品牌标「04 · 收页浮玻」：20×20 无底板标题栏专属标。
 * 浅色主题（冷雾纸白）与深色主题（深墨专注）使用各自配色，尺寸由父级布局控制。
 */
export default function Logo({
  size = 20,
  className,
}: {
  size?: number;
  className?: string;
}) {
  const dark = useResolvedTheme() === "dark";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      className={className}
      aria-hidden="true"
      data-variant={dark ? "dark" : "light"}
    >
      {/* 底层暖杏纸页 */}
      <g transform="rotate(-14 8 11)">
        <rect
          x="2.2"
          y="3.5"
          width="9.5"
          height="13.5"
          rx="1.6"
          fill={dark ? "#EACA8F" : "#E6C382"}
        />
      </g>
      {/* 中层靛青玻璃页 */}
      <g transform="rotate(-6 9.5 10.5)">
        <rect
          x="4.5"
          y="2.8"
          width="10"
          height="14.2"
          rx="1.6"
          fill={dark ? "#5D8DD3" : "#2B4C7E"}
        />
      </g>
      {/* 顶层瓷白首页 */}
      <rect
        x="7.5"
        y="2.5"
        width="10"
        height="15"
        rx="1.6"
        fill={dark ? "#F5F8FE" : "#FFFFFF"}
        stroke={dark ? "#8FB7F0" : "#2B4C7E"}
        strokeWidth={dark ? 0.95 : 1.15}
      />
      {/* 书签角标 */}
      <path d="M 13.5,2.5 L 16,2.5 L 16,7 L 14.75,5.9 L 13.5,7 Z" fill="#2B4C7E" />
      {/* 正文微线 */}
      <rect x="9.5" y="10" width="6" height="1.8" rx="0.9" fill="#2B4C7E" />
    </svg>
  );
}
