import dayLake from "../assets/lake-day.svg";
import nightLake from "../assets/lake-night.svg";
import { useTheme } from "../lib/theme";

/**
 * 侧栏底部山湖背景：按当前生效主题切换日间 / 夜间湖景。
 * 尺寸、定位与渐隐融入由调用方 CSS 控制；SVG 内部已设
 * `preserveAspectRatio="xMidYMax slice"`，固定在容器底部向上渐隐。
 */
export default function LakeScene({ className }: { className?: string }) {
  const { resolved } = useTheme();
  return (
    <img
      src={resolved === "dark" ? nightLake : dayLake}
      alt=""
      aria-hidden="true"
      draggable="false"
      className={className}
    />
  );
}
