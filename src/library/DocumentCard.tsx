import { useEffect, useState, type MouseEvent } from "react";
import { IconStar, IconStarFilled } from "../components/icons";
import { toggleFavorite } from "../lib/favorites";
import { formatSize, formatTime, kindMeta } from "../lib/kind";
import { splitPath } from "../lib/recent";
import Cover from "./covers";
import LibraryCardCover from "./LibraryCardCover";
import TagDotBadge from "./TagDotBadge";
import type { LibraryItem } from "./model";
import type { LibraryPreview } from "../services/contractM3";
import { ipcM3 } from "../services/ipcM3";
import { ipcV040 } from "../services/ipcV040";
import { isTauri } from "../services/env";
import { localImageBlobUrl, localImagePreview } from "./localImageCover";

const M3_COVER_KINDS = new Set(["epub", "csv", "tsv", "code", "image"]);

function M3Cover({ item }: { item: LibraryItem }) {
  const [preview, setPreview] = useState<LibraryPreview | null>(null);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    setPreview(null);
    if (!isTauri) return;
    if (item.kind === "image" && !item.docKey) {
      ipcV040.imagePathThumb(item.path, 256)
        .then((bytes) => {
          if (!alive) return;
          objectUrl = localImageBlobUrl(bytes);
          setPreview(localImagePreview(item.docKey, objectUrl));
        })
        .catch(() => undefined);
      return () => {
        alive = false;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }
    if (!item.docKey) return;
    ipcM3.libraryPreview(item.docKey, item.kind === "code" ? 5 : 4)
      .then((p) => { if (alive) setPreview(p); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [item.docKey, item.kind, item.path]);
  return <LibraryCardCover preview={preview} title={item.name} kind={item.kind} />;
}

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
  const useM3Cover = M3_COVER_KINDS.has(item.kind);
  const tags = item.tags ?? [];
  const toggleFav = (e: MouseEvent) => {
    e.stopPropagation();
    if (item.docKey && isTauri) {
      void ipcM3.librarySetStarred(item.docKey, !item.favorite)
        .then(() => window.dispatchEvent(new Event("quire:library-changed")))
        .catch(() => toggleFavorite({ path: item.path, name: item.name, kind: item.kind, size: item.size, dir }));
      return;
    }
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
        {useM3Cover ? <M3Cover item={item} /> : <Cover item={item} />}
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
        {tags.length > 0 ? (
          <div className="doc-card-tags" aria-label="标签">
            {tags.slice(0, 3).map((t) => <TagDotBadge key={t.id} tag={t} />)}
            {tags.length > 3 ? <span className="m3-tag-more">+{tags.length - 3}</span> : null}
          </div>
        ) : null}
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
