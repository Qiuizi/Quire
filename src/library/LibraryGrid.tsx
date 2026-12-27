import DocumentCard from "./DocumentCard";
import type { LibraryItem } from "./model";

export default function LibraryGrid({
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
    <div className="lib-grid" role="list">
      {items.map((it) => (
        <div key={it.path} role="listitem">
          <DocumentCard
            item={it}
            selected={it.path === selectedPath}
            onSelect={onSelect}
            onOpen={onOpen}
          />
        </div>
      ))}
    </div>
  );
}