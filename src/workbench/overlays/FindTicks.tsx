import { setSearch, useTabView } from "../../stores/viewerStore";

/** M2: hit tick marks on the canvas scrollbar edge; click a tick to jump to that hit. */
export default function FindTicks({ tabId }: { tabId: string }) {
  const view = useTabView(tabId);
  if (!view.searchOpen || view.searchTicks.length === 0) return null;
  const total = view.searchTicks.length;
  const active = Math.min(view.searchIndex, total - 1);
  return (
    <div className="wb-find-ticks" aria-hidden="true">
      {view.searchTicks.map((r, i) => (
        <button
          key={i}
          type="button"
          tabIndex={-1}
          className={`wb-find-tick${i === active ? " is-active" : ""}`}
          style={{ top: `${Math.min(100, Math.max(0, r * 100))}%` }}
          title={total > 0 ? `第 ${i + 1} 个命中` : undefined}
          onClick={() => setSearch(tabId, { searchIndex: i })}
        />
      ))}
    </div>
  );
}