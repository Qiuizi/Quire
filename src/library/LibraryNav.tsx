import { useEffect, useState, type ReactNode } from "react";
import { IconClock, IconEye, IconFolder, IconHome, IconStar } from "../components/icons";
import { canonicalPath, samePath } from "../lib/recent";
import { libraryItemFromBackend, libraryKindMatches, useLibraryItems, type LibraryItem } from "./model";
import {
  setLibraryCategory,
  useLibrary,
  type LibraryCategory,
} from "../stores/libraryStore";
import { getWorkspace, useWorkspace } from "../stores/workspaceStore";
import { ipcM3 } from "../services/ipcM3";
import { isTauri } from "../services/env";

const FORMATS: Array<{ kind: string; label: string }> = [
  { kind: "pdf", label: "PDF" },
  { kind: "docx", label: "DOCX" },
  { kind: "pptx", label: "PPTX" },
  { kind: "xlsx", label: "XLSX" },
  { kind: "epub", label: "EPUB" },
  { kind: "csv", label: "CSV" },
  { kind: "image", label: "图片" },
  { kind: "code", label: "代码" },
  { kind: "markdown", label: "Markdown" },
  { kind: "text", label: "纯文本" },
];

/** 14px 细线格式图标：与侧栏玻璃胶囊统一 1.4px 圆角描边。 */
function FormatGlyph({ kind }: { kind: string }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "pdf" ? (
        <>
          <path d="M4.5 2.75h5.6l3.4 3.4v9.1a.5.5 0 0 1-.5.5H4.5a.5.5 0 0 1-.5-.5v-12a.5.5 0 0 1 .5-.5Z" />
          <path d="M10 2.85V6.2h3.4" />
          <path d="M6.4 12.5V9.8h1.2a1 1 0 0 1 0 2H6.4" />
        </>
      ) : kind === "docx" ? (
        <>
          <path d="M4.5 2.75h5.6l3.4 3.4v9.1a.5.5 0 0 1-.5.5H4.5a.5.5 0 0 1-.5-.5v-12a.5.5 0 0 1 .5-.5Z" />
          <path d="M10 2.85V6.2h3.4" />
          <path d="M6.4 10h5.2M6.4 12.6h3.6" />
        </>
      ) : kind === "pptx" ? (
        <>
          <rect x="2.6" y="3.5" width="12.8" height="9" rx="1.3" />
          <path d="M9 12.5v2.8M6 15.3h6M6.2 8h5.6" />
        </>
      ) : kind === "xlsx" ? (
        <>
          <rect x="3" y="3" width="12" height="12" rx="1.6" />
          <path d="M3 7h12M3 11h12M7 3v12M11 3v12" />
        </>
      ) : kind === "epub" ? (
        <>
          <path d="M9 4.2C7.4 3.1 5.5 2.8 3.3 3.1v10.3c2.2-.3 4.1 0 5.7 1.1 1.6-1.1 3.5-1.4 5.7-1.1V3.1C12.5 2.8 10.6 3.1 9 4.2Z" />
          <path d="M9 4.2v10.3" />
        </>
      ) : kind === "csv" ? (
        <>
          <rect x="2.8" y="3.2" width="12.4" height="11.6" rx="1.4" />
          <path d="M2.8 6.8h12.4M2.8 10.3h12.4M6.2 3.2v11.6M9.8 3.2v11.6" />
        </>
      ) : kind === "code" ? (
        <>
          <path d="M6.2 5.4 2.9 9l3.3 3.6M11.8 5.4 15.1 9l-3.3 3.6M10.1 4.2 7.9 13.8" />
        </>
      ) : kind === "image" ? (
        <>
          <rect x="2.8" y="3.4" width="12.4" height="11.2" rx="1.6" />
          <circle cx="6.6" cy="7" r="1.1" />
          <path d="M3.4 12.8 7.2 9.4l2.6 2.3 2-1.7 2.8 2.8" />
        </>
      ) : kind === "md" ? (
        <>
          <path d="M3 13.5V5l2.8 4L8.6 5v8.5" />
          <path d="M12.2 5.2v7.6m-2-2.2 2 2.2 2-2.2" />
        </>
      ) : (
        <>
          <path d="M3.2 4.5h11.6M3.2 9h11.6M3.2 13.5h7.4" />
        </>
      )}
    </svg>
  );
}

function folderLabel(dir: string): string {
  if (!dir) return "未知位置";
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? parts.join("\\") : `…\\${parts.slice(-2).join("\\")}`;
}

export default function LibraryNav() {
  const localItems = useLibraryItems();
  const [truthItems, setTruthItems] = useState<LibraryItem[] | null>(null);
  const lib = useLibrary();
  const ws = useWorkspace();
  const openPaths = new Set(ws.tabs.map((t) => canonicalPath(t.path)));

  // Count / filter against the truth library when running under Tauri, so drag-imported EPUB/CSV/code files show up.
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    const load = () => {
      ipcM3.libraryList(undefined, "lastOpened", 200).then((res) => {
        if (!alive) return;
        if (res.items.length > 0) {
          const opened = new Set(getWorkspace().tabs.map((t) => canonicalPath(t.path)));
          setTruthItems(res.items.map((it) => libraryItemFromBackend(it, opened)));
        } else {
          setTruthItems(null);
        }
      }).catch(() => undefined);
    };
    load();
    window.addEventListener("quire:library-changed", load);
    return () => {
      alive = false;
      window.removeEventListener("quire:library-changed", load);
    };
  }, []);

  const baseItems = truthItems ?? localItems;
  const items = truthItems
    ? baseItems.map((it) => ({ ...it, open: openPaths.has(canonicalPath(it.path)) }))
    : baseItems;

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
            <span className={`lib-nav-count${it.count === 0 ? " is-zero" : ""}`}>{it.count}</span>
          </button>
        ))}
      </div>

      <div className="lib-nav-heading">按格式</div>
      <div className="lib-nav-group">
        {FORMATS.map((f) => {
          const n = items.filter((it) => libraryKindMatches(it.kind, f.kind)).length;
          const cat: LibraryCategory = `kind:${f.kind}`;
          return (
            <button
              key={f.kind}
              type="button"
              className={`lib-nav-item${isActive(cat) ? " is-active" : ""}${n === 0 ? " is-dim" : ""}`}
              onClick={() => setLibraryCategory(cat)}
            >
              <span className="lib-nav-icon"><FormatGlyph kind={f.kind} /></span>
              <span className="lib-nav-label">{f.label}</span>
              <span className={`lib-nav-count${n === 0 ? " is-zero" : ""}`}>{n}</span>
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
