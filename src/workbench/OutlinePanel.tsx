import { useEffect, useState } from "react";
import type { OutlineNode } from "../viewers/adapter";

export default function OutlinePanel({
  items,
  warnings,
  loading,
  pageNav,
  activePage,
  onSelect,
}: {
  items: OutlineNode[];
  warnings: string[];
  loading: boolean;
  pageNav: boolean;
  activePage: number;
  onSelect: (node: OutlineNode) => void;
}) {
  if (loading) return <div className="wb-drawer-empty">正在读取目录…</div>;
  if (items.length === 0) return <div className="wb-drawer-empty">此文档没有目录</div>;
  return (
    <div className="outline-panel">
      <OutlineList nodes={items} depth={0} pageNav={pageNav} activePage={activePage} onSelect={onSelect} />
      {warnings.length > 0 ? <div className="wb-drawer-note">部分目录项无法定位</div> : null}
    </div>
  );
}

function OutlineList({
  nodes,
  depth,
  pageNav,
  activePage,
  onSelect,
}: {
  nodes: OutlineNode[];
  depth: number;
  pageNav: boolean;
  activePage: number;
  onSelect: (node: OutlineNode) => void;
}) {
  return (
    <ul className="outline-list" role={depth === 0 ? "tree" : "group"}>
      {nodes.map((n) => {
        const disabled = pageNav && n.page == null;
        const active = pageNav && n.page != null && n.page === activePage;
        return (
          <li key={n.id} role="treeitem" aria-expanded={n.children.length > 0 ? true : undefined}>
            <button
              type="button"
              className={`outline-item${active ? " is-active" : ""}${disabled ? " is-disabled" : ""}`}
              style={{ paddingLeft: `${10 + Math.min(depth, 6) * 12}px` }}
              disabled={disabled}
              title={n.title}
              onClick={() => onSelect(n)}
            >
              <span className="outline-title">{n.title || "（无标题）"}</span>
              {pageNav && n.page != null ? <span className="outline-page">{n.page + 1}</span> : null}
            </button>
            {n.children.length > 0 ? (
              <OutlineList
                nodes={n.children}
                depth={depth + 1}
                pageNav={pageNav}
                activePage={activePage}
                onSelect={onSelect}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}