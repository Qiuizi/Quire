/**
 * 统一的折角纸形文件类型图标：纸页轮廓描边 + 底部类型后缀小字。
 * 描边 / 文字颜色走主题 CSS 变量 `--kind-<id>`，回退值为日间配色；
 * 夜间配色在主题里覆盖同名变量。
 */

type KindId = "md" | "pdf" | "xlsx" | "pptx" | "docx" | "txt" | "unknown";

const KIND_META: Record<
  KindId,
  { day: string; night: string; label: string; labelSize: number }
> = {
  md: { day: "#2F6FED", night: "#7EA6FF", label: "MD", labelSize: 6.4 },
  pdf: { day: "#E0563F", night: "#FF7A63", label: "PDF", labelSize: 6.0 },
  xlsx: { day: "#1EA56B", night: "#4ECB8F", label: "XLS", labelSize: 6.0 },
  pptx: { day: "#8B5CF6", night: "#B59BFF", label: "PPT", labelSize: 6.0 },
  docx: { day: "#2F6FED", night: "#7EA6FF", label: "DOC", labelSize: 5.8 },
  txt: { day: "#7C8799", night: "#A9B1C2", label: "TXT", labelSize: 5.6 },
  unknown: { day: "#7C8799", night: "#A9B1C2", label: "FILE", labelSize: 5.2 },
};

function normalizeKind(raw: string): KindId {
  const ext = raw.toLowerCase().trim().split(".").pop() ?? "";
  if (ext === "markdown" || ext === "mdown" || ext === "mkd" || ext === "md") return "md";
  if (ext === "pdf") return "pdf";
  if (ext === "xlsx" || ext === "xls") return "xlsx";
  if (ext === "pptx" || ext === "ppt") return "pptx";
  if (ext === "docx" || ext === "doc") return "docx";
  if (ext === "txt" || ext === "text" || ext === "log") return "txt";
  return "unknown";
}

/** 返回类型对应的日间回退色（hex）；夜间请在主题里覆盖 `--kind-<id>`。 */
export function kindColor(kind: string): string {
  return KIND_META[normalizeKind(kind)].day;
}

export default function FileIcon({
  kind,
  size = 20,
  className,
}: {
  kind: string;
  size?: number;
  className?: string;
}) {
  const id = normalizeKind(kind);
  const meta = KIND_META[id];
  const color = `var(--kind-${id}, ${meta.day})`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* 折角纸页轮廓 */}
      <path
        d="M6.4 3 H14 L18.8 7.8 V20.6 A1.8 1.8 0 0 1 17 22.4 H6.4 A1.8 1.8 0 0 1 4.6 20.6 V4.8 A1.8 1.8 0 0 1 6.4 3 Z"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 折角折线 */}
      <path
        d="M14 3 V7.8 H18.8"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 类型后缀小字 */}
      <text
        x="12"
        y="17.6"
        textAnchor="middle"
        fontSize={meta.labelSize}
        fontWeight={700}
        letterSpacing="0.15"
        fill={color}
        fontFamily="system-ui, -apple-system, 'Segoe UI', sans-serif"
      >
        {meta.label}
      </text>
    </svg>
  );
}
