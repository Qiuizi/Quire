import type { MouseEvent } from "react";
import { IconStar, IconStarFilled } from "../components/icons";
import { toggleFavorite } from "../lib/favorites";
import { formatSize, formatTime, kindMeta } from "../lib/kind";
import { splitPath } from "../lib/recent";
import Cover from "./covers";
import type { LibraryItem } from "./model";

export default function DocumentCard({
  item,
  selected,
  onOpen,
  onSelect,
}: {
  item: LibraryItem;
  selected: boolean;
  onOpen: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const meta = kindMeta(item.kind);
  const dir = splitPath(item.path).dir;
  const time = item.at > 0 ? formatTime(item.at, Date.now()) : "";
  const toggleFav = (e: MouseEvent) => {
    e.stopPropagation();
    toggleFavorite({ path: item.path, name: item.name, kind: item.kind, size: item.size, dir });
  };
  return (
    <div
      className={`doc-card${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      data-path={item.path}
      title={item.name}
      onClick={() => onSelect(item.path)}
      onDoubleClick={() => onOpen(item.path)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onOpen(item.path);
        } else if (e.key === " ") {
          e.preventDefault();
          onSelect(item.path);
        }
      }}
    >
      <div className={`doc-card-cover${item.open ? " has-open-badge" : ""}`}>
        <Cover item={item} />
        <button
          type="button"
          className={`doc-card-fav${item.favorite ? " is-on" : ""}`}
          title={item.favorite ? "取消收藏" : "收藏"}
          aria-label={item.favorite ? "取消收藏" : "收藏"}
          aria-pressed={item.favorite}
          onClick={toggleFav}
        >
          {item.favorite ? <IconStarFilled size={13} /> : <IconStar size={13} />}
        </button>
        {item.open ? <span className="doc-card-open" title="正在阅读">阅读中</span> : null}
      </div>
      <div className="doc-card-meta">
        <div className="doc-card-name">{item.name}</div>
        <div className="doc-card-sub">
          {meta.label}
          {item.size > 0 ? ` · ${formatSize(item.size)}` : ""}
          {time ? ` · ${time}` : ""}
        </div>
        {item.position ? <div className="doc-card-pos">{item.position}</div> : null}
      </div>
    </div>
  );
}