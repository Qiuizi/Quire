import { hexA, kindMeta } from "../platform";

type Props = {
  kind: string;
  size?: number;
};

/** 文件类型的小色块徽标：半透明着色底 + 同色系字。 */
export default function TypeBadge({ kind, size = 36 }: Props) {
  const m = kindMeta(kind);
  return (
    <span
      className="type-badge"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        background: `linear-gradient(160deg, ${hexA(m.color, 0.26)}, ${hexA(m.color, 0.1)})`,
        color: m.color,
        fontSize: Math.max(8, Math.round(size * 0.25)),
        boxShadow: `inset 0 0 0 1px ${hexA(m.color, 0.28)}`,
      }}
    >
      {m.label}
    </span>
  );
}