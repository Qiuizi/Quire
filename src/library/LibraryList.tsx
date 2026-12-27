import { IconStar, IconStarFilled } from "../components/icons";
import { toggleFavorite } from "../lib/favorites";
import { formatSize, formatTime, kindMeta } from "../lib/kind";
import { splitPath } from "../lib/recent";
import Cover from "./covers";
import type { LibraryItem } from "./model";

export default function LibraryList({
  items,
  selectedPath,
  onSelect,
  onOpen,
}: {
  items: LibraryItem[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  return (
    <div className="lib-list" role="list">
      <div className="lib-list-head" aria-hidden="true">
        <span className="lib-col-cover" />
        <span className="lib-col-name">名称</span>
        <span className="lib-col-kind">格式</span>
        <span className="lib-col-size">大小</span>
        <span className="lib-col-pos">上次位置</span>
        <span className="lib-col-time">最近打开</span>
        <span className="lib-col-act" />
      </div>
      {items.map((it) => {
        const meta = kindMeta(it.kind);
        const dir = splitPath(it.path).dir;
        const selected = it.path === selectedPath;
        return (
          <div
            key={it.path}
            role="listitem"
            tabIndex={0}
            className={`lib-list-row${selected ? " is-selected" : ""}`}
            title={it.name}
            onClick={() => onSelect(it.path)}
            onDoubleClick={() => onOpen(it.path)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onOpen(it.path);
              } else if (e.key === " ") {
                e.preventDefault();
                onSelect(it.path);
              }
            }}
          >
            <span className="lib-col-cover">
              <Cover item={it} mini />
            </span>
            <span className="lib-col-name">
              <span className="lib-list-name">{it.name}</span>
              <span className="lib-list-dir">{dir}</span>
            </span>
            <span className="lib-col-kind">
              <span className="lib-kind-pill">{meta.label}</span>
            </span>
            <span className="lib-col-size">{it.size > 0 ? formatSize(it.size) : "—"}</span>
            <span className="lib-col-pos">{it.position || (it.open ? "正在阅读" : "—")}</span>
            <span className="lib-col-time">{it.at > 0 ? formatTime(it.at, Date.now()) : "—"}</span>
            <span className="lib-col-act">
              <button
                type="button"
                className={`lib-list-fav${it.favorite ? " is-on" : ""}`}
                title={it.favorite ? "取消收藏" : "收藏"}
                aria-label={it.favorite ? "取消收藏" : "收藏"}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFavorite({ path: it.path, name: it.name, kind: it.kind, size: it.size, dir });
                }}
              >
                {it.favorite ? <IconStarFilled size={13} /> : <IconStar size={13} />}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(it.path);
                }}
              >
                打开
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}