import { useRef, useState, type DragEvent } from "react";
import { ipcM3 } from "../../services/ipcM3";
import { toast } from "../../stores/notificationStore";
import type { LibraryImportResult } from "../../services/contractM3";

/** Full-window drag import overlay. Only registers paths on drop; never moves/copies source files. */
export default function DropImportOverlay({
  onImported,
  active: controlledActive,
}: {
  onImported?: (res: LibraryImportResult) => void;
  /** Controlled visual mode used by App.tsx (window dragenter) and Tauri OS drop flow. */
  active?: boolean;
}) {
  const depth = useRef(0);
  const [ownActive, setOwnActive] = useState(false);
  const active = controlledActive ?? ownActive;

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setOwnActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    const paths = files.map((f) => (f as File & { path?: string }).path).filter((p): p is string => Boolean(p));
    const raw = e.dataTransfer.getData("text/uri-list");
    if (!paths.length && raw) paths.push(...raw.split(/\r?\n/).filter((l) => l && !l.startsWith("#")));
    if (!paths.length) return;
    try {
      const res = await ipcM3.libraryImport(paths, true);
      toast(`已导入 ${res.imported.length} 个 · 重复 ${res.duplicates.length} 个 · 不支持 ${res.unsupported.length} 个`);
      window.dispatchEvent(new Event("quire:library-changed"));
      onImported?.(res);
    } catch {
      toast("导入失败，原文件未被移动或修改");
    }
  };

  const controlled = controlledActive !== undefined;
  return (
    <div
      className={`m3-drop-host${active ? " is-active" : ""}${controlled ? " is-controlled" : ""}`}
      data-drop-active={active ? "true" : "false"}
      onDragEnter={controlled ? undefined : (e) => { e.preventDefault(); depth.current += 1; setOwnActive(true); }}
      onDragOver={controlled ? undefined : (e) => { e.preventDefault(); }}
      onDragLeave={controlled ? undefined : () => { depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setOwnActive(false); }}
      onDrop={controlled ? undefined : (e) => void onDrop(e)}
    >
      {active ? (
        <div className="m3-drop-overlay glass" role="status" aria-label="拖入以导入书库">
          <div className="m3-drop-frame">松手导入到书库（仅登记，不移动原文件）</div>
        </div>
      ) : null}
    </div>
  );
}