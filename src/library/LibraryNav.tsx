import type { ReactNode } from "react";
import { IconClock, IconEye, IconFolder, IconHome, IconStar } from "../components/icons";
import { canonicalPath, samePath } from "../lib/recent";
import { useLibraryItems } from "./model";
import {
  setLibraryCategory,
  useLibrary,
  type LibraryCategory,
} from "../stores/libraryStore";
import { useWorkspace } from "../stores/workspaceStore";

const FORMATS: Array<{ kind: string; label: string }> = [
  { kind: "pdf", label: "PDF" },
  { kind: "docx", label: "DOCX" },
  { kind: "pptx", label: "PPTX" },
  { kind: "xlsx", label: "XLSX" },
  { kind: "md", label: "Markdown" },
  { kind: "txt", label: "纯文本" },
];

function folderLabel(dir: string): string {
  if (!dir) return "未知位置";
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? parts.join("\\") : `…\\${parts.slice(-2).join("\\")}`;
}

export default function LibraryNav() {
  const items = useLibraryItems();
  const lib = useLibrary();
  const ws = useWorkspace();
  const openPaths = new Set(ws.tabs.map((t) => canonicalPath(t.path)));

  const counts = new Map<string, number>();
  for (const it of items) counts.set(it.kind, (counts.get(it.kind) ?? 0) + 1);

  const folders: Array<{ dir: string; count: number }> = [];
  for (const it of items) {
    if (!it.dir) continue;
    const hit = folders.find((f) => samePath(f.dir, it.dir));
    if (hit) hit.count += 1;
    else folders.push({ dir: it.dir, count: 1 });
  }
  folders.sort((a, b) => b.count - a.count);

  const main: Array<{ id: LibraryCategory; label: string; icon: ReactNode; count: number }> = [
    { id: "all", label: "全部文档", icon: <IconHome size={15} />, count: items.length },
    { id: "recent", label: "最近阅读", icon: <IconClock size={15} />, count: items.filter((i) => i.at > 0).length },
    { id: "favorites", label: "收藏", icon: <IconStar size={15} />, count: items.filter((i) => i.favorite).length },
    { id: "open", label: "正在阅读", icon: <IconEye size={15} />, count: items.filter((i) => openPaths.has(canonicalPath(i.path))).length },
  ];

  const isActive = (c: LibraryCategory) => lib.category === c;

  return (
    <nav className="lib-nav" aria-label="书库导航">
      <div className="lib-nav-group">
        {main.map((it) => (
          <button
            key={it.id}
            type="button"
            className={`lib-nav-item${isActive(it.id) ? " is-active" : ""}`}
            onClick={() => setLibraryCategory(it.id)}
          >
            <span className="lib-nav-icon">{it.icon}</span>
            <span className="lib-nav-label">{it.label}</span>
            <span className="lib-nav-count">{it.count}</span>
          </button>
        ))}
      </div>

      <div className="lib-nav-heading">按格式</div>
      <div className="lib-nav-group">
        {FORMATS.map((f) => {
          const n = counts.get(f.kind) ?? 0;
          const cat: LibraryCategory = `kind:${f.kind}`;
          return (
            <button
              key={f.kind}
              type="button"
              className={`lib-nav-item${isActive(cat) ? " is-active" : ""}${n === 0 ? " is-dim" : ""}`}
              onClick={() => setLibraryCategory(cat)}
            >
              <span className="lib-nav-label">{f.label}</span>
              <span className="lib-nav-count">{n}</span>
            </button>
          );
        })}
      </div>

      <div className="lib-nav-heading">按文件夹</div>
      <div className="lib-nav-group">
        {folders.length === 0 ? (
          <div className="lib-nav-empty">打开过的文档会按所在文件夹归类</div>
        ) : (
          folders.slice(0, 12).map((f) => {
            const cat: LibraryCategory = `folder:${f.dir}`;
            return (
              <button
                key={f.dir}
                type="button"
                className={`lib-nav-item${isActive(cat) ? " is-active" : ""}`}
                title={f.dir}
                onClick={() => setLibraryCategory(cat)}
              >
                <span className="lib-nav-icon"><IconFolder size={14} /></span>
                <span className="lib-nav-label lib-nav-folder">{folderLabel(f.dir)}</span>
                <span className="lib-nav-count">{f.count}</span>
              </button>
            );
          })
        )}
      </div>
    </nav>
  );
}