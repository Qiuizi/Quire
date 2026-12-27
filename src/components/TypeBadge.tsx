import { kindMeta } from "../lib/kind";

type Props = {
  kind: string;
  size?: number;
};

/** 文件类型徽标：同色系着色底 + 标签文字，颜色全部来自 Token。 */
export default function TypeBadge({ kind, size = 36 }: Props) {
  const m = kindMeta(kind);
  return (
    <span
      className="type-badge"
      data-kind={kind}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        fontSize: Math.max(8, Math.round(size * 0.25)),
      }}
    >
      {m.label}
    </span>
  );
}