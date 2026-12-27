import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { LakeScene, SidebarBrand } from "../components/Sidebar";
import { HomeTitlebar } from "../components/Titlebar";
import FileIcon from "../components/FileIcon";
import {
  IconBookmark,
  IconFolder,
  IconGrid,
  IconHome,
  IconList,
  IconMore,
  IconOpenFile,
  IconSettings,
  IconStar,
  IconStarFilled,
} from "../components/icons";
import { formatSize, kindMeta } from "../platform";
import { formatTime, normalizeKind, type RecentEntry } from "../lib/recent";
import {
  buildHomeSections,
  deriveLocations,
  displayLocation,
  locationLabel,
  matchesQuery,
} from "../lib/homeModel";
import { resetHomeUi, setHomeUi, useHomeUi } from "../lib/homeUi";
import { isFavorite, removeFavorite, toggleFavorite, useFavorites } from "../lib/favorites";
import { useThumb, type ThumbData } from "../lib/thumbnails";
import { updatePrefs, usePrefs } from "../lib/prefs";
import { HomeMenu, type HomeMenuItem } from "../home/HomeMenu";

type OpenTab = { id: string; name: string; kind: string; path: string };

type Props = {
  recent: RecentEntry[];
  preview: boolean;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
  onOpenSettings: () => void;
  onOpenDemo?: () => void;
  openTabs: OpenTab[];
  onSelectTab: (id: string) => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
};

/* ---------------- 小工具 ---------------- */

function kindVar(kind: string): string {
  return `var(--kind-${normalizeKind(kind)}, var(--kind-unknown))`;
}

/** 卡片第二行：优先阅读进度，其次「类型 · 大小」，最后回落到时间。 */
function metaLine(entry: RecentEntry, now: number): string {
  if (entry.position) return entry.position;
  const cn = kindMeta(entry.kind).cn;
  if (entry.size > 0) return `${cn} · ${formatSize(entry.size)}`;
  return formatTime(entry.at, now) || cn;
}

/* ---------------- 缩略图预览 ---------------- */

function FormatCover({ entry }: { entry: RecentEntry }) {
  const meta = kindMeta(entry.kind);
  const style = { "--cover-kind": kindVar(entry.kind) } as CSSProperties;
  const rawExt = entry.name.includes(".") ? entry.name.split(".").pop() ?? "" : "";
  const ext = rawExt && rawExt.length <= 5 ? rawExt.toUpperCase() : meta.cn;
  return (
    <div className="format-cover" style={style} data-cover-kind={entry.kind}>
      <div className="fc-top">
        <span className="fc-ext">{ext}</span>
        <FileIcon kind={entry.kind} size={28} />
      </div>
      <div className="fc-name" title={entry.name}>
        {entry.name}
      </div>
      <div className="fc-bottom">
        <span className="fc-label">{meta.cn}</span>
        {entry.position ? <span className="fc-pos">{entry.position}</span> : null}
      </div>
    </div>
  );
}

function PreviewThumb({ entry, thumb }: { entry: RecentEntry; thumb: ThumbData | null }) {
  if (thumb?.type === "image") {
    return <img className="cc-thumb-img" src={thumb.dataUrl} alt="" draggable={false} />;
  }
  if (thumb?.type === "text") {
    return (
      <div className="cc-thumb-text">
        {thumb.eyebrow ? <div className="ct-eyebrow">{thumb.eyebrow}</div> : null}
        {thumb.title ? <div className="ct-title">{thumb.title}</div> : null}
        {thumb.lines.length > 0 ? (
          <div className="ct-lines">
            {thumb.lines.map((l, i) => (
              <p key={i}>{l}</p>
            ))}
          </div>
        ) : null}
      </div>
    );
  }
  return <FormatCover entry={entry} />;
}

/* ---------------- 续读 / 网格卡片 ---------------- */

function ContinueCard({
  entry,
  fav,
  variant,
  now,
  onOpen,
  onToggleFav,
}: {
  entry: RecentEntry;
  fav: boolean;
  variant: "continue" | "grid";
  now: number;
  onOpen: () => void;
  onToggleFav: () => void;
}) {
  const thumb = useThumb(entry.path);
  const meta = metaLine(entry, now);
  return (
    <article className={`continue-card ${variant === "grid" ? "grid-card" : ""}`} data-testid="continue-card">
      <button
        className="cc-preview"
        type="button"
        aria-label={`打开 ${entry.name}`}
        onClick={onOpen}
      >
        <PreviewThumb entry={entry} thumb={thumb} />
      </button>
      <div className="cc-info">
        <button
          type="button"
          className="cc-open"
          aria-label={`打开 ${entry.name}`}
          title={entry.name}
          onClick={onOpen}
        >
          <FileIcon kind={entry.kind} size={20} />
          <span className="cc-name" title={entry.name}>
            {entry.name}
          </span>
        </button>
        <button
          type="button"
          className="cc-meta cc-meta-btn"
          aria-label={`继续阅读 ${entry.name}`}
          title={meta}
          onClick={onOpen}
        >
          {meta}
        </button>
        <button
          type="button"
          className={`icon-btn cc-star ${fav ? "is-on" : ""}`}
          aria-label={fav ? `取消收藏 ${entry.name}` : `收藏 ${entry.name}`}
          aria-pressed={fav}
          title={fav ? "取消收藏" : "收藏"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFav();
          }}
        >
          {fav ? <IconStarFilled size={16} /> : <IconStar size={16} />}
        </button>
      </div>
    </article>
  );
}

/* ---------------- 最近列表行 ---------------- */

function RecentRow({
  entry,
  fav,
  favMode,
  visible,
  now,
  onOpen,
  onToggleFav,
  onRemoveRecent,
  onRemoveFav,
}: {
  entry: RecentEntry;
  fav: boolean;
  favMode: boolean;
  visible: RecentEntry[];
  now: number;
  onOpen: () => void;
  onToggleFav: () => void;
  onRemoveRecent: () => void;
  onRemoveFav: () => void;
}) {
  const loc = displayLocation(entry, visible);
  const menuItems: HomeMenuItem[] = [
    {
      key: "open",
      label: "打开文件",
      icon: <IconOpenFile size={16} />,
      onClick: onOpen,
    },
    {
      key: "fav",
      label: fav ? "取消收藏" : "收藏",
      icon: fav ? <IconStarFilled size={16} /> : <IconStar size={16} />,
      onClick: onToggleFav,
    },
    favMode
      ? {
          key: "remove-fav",
          label: "移除收藏",
          danger: true,
          onClick: onRemoveFav,
        }
      : {
          key: "remove-recent",
          label: "移除记录",
          danger: true,
          onClick: onRemoveRecent,
        },
  ];

  return (
    <div className="recent-row" data-testid="recent-row">
      <button className="recent-main" type="button" title={entry.path} onClick={onOpen}>
        <span className="recent-file">
          <FileIcon kind={entry.kind} size={20} />
          <span className="recent-name-cell">
            <span className="recent-name" title={entry.name}>
              {entry.name}
            </span>
            {entry.position ? <span className="recent-pos">{entry.position}</span> : null}
          </span>
        </span>
        <span className="recent-dir" title={entry.dir || entry.path || "（根目录）"}>
          {loc}
        </span>
        <span className="recent-time">{formatTime(entry.at, now)}</span>
      </button>
      <HomeMenu
        ariaLabel={`更多操作：${entry.name}`}
        items={menuItems}
        trigger={<IconMore size={17} />}
      />
    </div>
  );
}

/* ---------------- 视图切换（列表 / 网格） ---------------- */

function ViewSwitch({
  homeView,
  onSet,
}: {
  homeView: "list" | "grid";
  onSet: (v: "list" | "grid") => void;
}) {
  return (
    <div className="segmented view-switch" role="group" aria-label="视图切换">
      <button
        type="button"
        className={homeView === "list" ? "active" : ""}
        data-testid="view-list"
        aria-label="列表视图"
        title="列表视图"
        onClick={() => onSet("list")}
      >
        <IconList size={16} />
      </button>
      <button
        type="button"
        className={homeView === "grid" ? "active" : ""}
        data-testid="view-grid"
        aria-label="网格视图"
        title="网格视图"
        onClick={() => onSet("grid")}
      >
        <IconGrid size={16} />
      </button>
    </div>
  );
}

/* ---------------- 首页主组件 ---------------- */

export default function Home({
  recent,
  preview,
  onOpenFile,
  onOpenRecent,
  onRemoveRecent,
  onClearRecent,
  onOpenSettings,
  onOpenDemo,
  openTabs,
  onSelectTab,
  onBack,
  onForward,
  canBack,
  canForward,
}: Props) {
  const homeUi = useHomeUi();
  const { query, location, favoritesOnly } = homeUi;
  const favs = useFavorites();
  const prefs = usePrefs();

  const [collapsed, setCollapsed] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const favPaths = useMemo(() => favs.map((f) => f.path), [favs]);

  // 最近记录里按路径建索引，供收藏页取阅读进度
  const recentByPath = useMemo(() => {
    const m = new Map<string, RecentEntry>();
    for (const r of recent) {
      m.set(r.path.replace(/[\\/]+$/, "").toLowerCase(), r);
    }
    return m;
  }, [recent]);

  // 收藏页条目：进度从同路径最近记录取，没有就回落到类型 · 大小
  const favEntries = useMemo<RecentEntry[]>(() => {
    if (!favoritesOnly) return [];
    return favs
      .filter((f) => matchesQuery(f, query))
      .map((f) => {
        const rec = recentByPath.get(f.path.replace(/[\\/]+$/, "").toLowerCase());
        return {
          path: f.path,
          name: f.name,
          kind: f.kind,
          size: f.size,
          at: f.at,
          dir: f.dir,
          position: rec?.position,
        };
      });
  }, [favoritesOnly, favs, query, recentByPath]);

  const sections = useMemo(
    () => buildHomeSections(recent, { query, location, favoritesOnly, favoritePaths: favPaths }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recent, query, location, favoritesOnly, favPaths.join("|")],
  );

  const browsing = favoritesOnly || query.trim().length > 0 || location !== null;
  const visible: RecentEntry[] = favoritesOnly ? favEntries : sections.visible;
  const continueCards = sections.continueCards;
  const rows: RecentEntry[] = favoritesOnly ? favEntries : sections.listRows;

  const locations = useMemo(() => deriveLocations(recent, favs), [recent, favs]);

  const homeActive = !favoritesOnly && !location && !query.trim();
  const favActive = favoritesOnly;

  // 时间相对刷新
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // 清空确认 4 秒后自动取消
  useEffect(() => {
    if (!confirmClear) return;
    const id = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(id);
  }, [confirmClear]);

  // Ctrl/Cmd+F 聚焦搜索框；不拦截输入法 composing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const goHome = () => {
    resetHomeUi();
    contentRef.current?.scrollTo({ top: 0 });
  };

  const goFavorites = () => setHomeUi({ favoritesOnly: true, location: null });

  const pickLocation = (dir: string, active: boolean) => {
    if (active) setHomeUi({ location: null });
    else setHomeUi({ location: dir, favoritesOnly: false });
  };

  const clearFilters = () => resetHomeUi();

  const toggleFav = (entry: RecentEntry) => {
    toggleFavorite({
      path: entry.path,
      name: entry.name,
      kind: entry.kind,
      size: entry.size,
      dir: entry.dir,
    });
  };

  const onConfirmClear = () => {
    onClearRecent();
    resetHomeUi();
    setConfirmClear(false);
  };

  const title = favoritesOnly
    ? "收藏"
    : location
      ? `${locationLabel(location)} 的文件`
      : query.trim()
        ? "搜索结果"
        : "继续阅读";

  const tabsMenuItems: HomeMenuItem[] = openTabs.map((t) => ({
    key: t.id,
    label: t.name,
    icon: <FileIcon kind={t.kind} size={18} />,
    hint: kindMeta(t.kind).label,
    onClick: () => onSelectTab(t.id),
  }));

  const emptyAll = !browsing && recent.length === 0 && favs.length === 0;

  return (
    <div className={`home-screen home ${collapsed ? "is-collapsed" : ""}`}>
      <aside className="home-sidebar sidebar">
        <SidebarBrand collapsed={collapsed} onHome={goHome} onCollapse={() => setCollapsed((c) => !c)} />

        <nav className="side-nav" aria-label="首页导航">
          <button
            type="button"
            className={`nav-item ${homeActive ? "active" : ""}`}
            aria-current={homeActive ? "page" : undefined}
            onClick={goHome}
          >
            <IconHome size={18} />
            <span>首页</span>
          </button>
          <button
            type="button"
            className={`nav-item ${favActive ? "active" : ""}`}
            aria-current={favActive ? "page" : undefined}
            onClick={goFavorites}
          >
            <IconBookmark size={18} />
            <span>收藏</span>
            <span className="nav-count">{favs.length}</span>
          </button>
        </nav>

        {locations.length > 0 ? (
          <>
            <div className="side-divider" />
            <div className="side-label">常用位置</div>
            <div className="side-locations">
              {locations.map((loc) => {
                const active = location !== null && location.toLowerCase() === loc.dir.toLowerCase();
                return (
                  <button
                    key={loc.dir}
                    type="button"
                    className={`loc-item ${active ? "active" : ""}`}
                    aria-current={active ? "true" : undefined}
                    title={loc.dir}
                    onClick={() => pickLocation(loc.dir, active)}
                  >
                    <IconFolder size={17} />
                    <span>{loc.label}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : null}

        <div className="side-spacer" />

        <div className="side-foot">
          <button
            type="button"
            className="nav-item settings-item"
            title="设置"
            onClick={onOpenSettings}
          >
            <IconSettings size={18} />
            <span>设置</span>
          </button>
        </div>

        <LakeScene />
      </aside>

      <div className="home-main">
        <HomeTitlebar
          canBack={canBack}
          canForward={canForward}
          onBack={onBack}
          onForward={onForward}
          query={query}
          onQueryChange={(q) => setHomeUi({ query: q })}
          searchInputRef={searchInputRef}
          onOpenFile={onOpenFile}
        />

        <div className="home-content" ref={contentRef}>
          <div className="home-content-inner">
            {preview ? <div className="home-preview-note">浏览器预览 · 模拟数据</div> : null}

            <div className="home-section-head">
              <h1 className="home-title">{title}</h1>
              <div className="home-head-actions">
                {openTabs.length > 0 ? (
                  <HomeMenu
                    ariaLabel="已打开的标签页"
                    trigger={
                      <>
                        <IconList size={16} />
                        <span>已打开 · {openTabs.length}</span>
                      </>
                    }
                    triggerClassName="tabs-trigger"
                    items={tabsMenuItems}
                  />
                ) : null}
                <button
                  type="button"
                  className="btn btn-primary open-primary"
                  data-testid="open-file"
                  onClick={onOpenFile}
                >
                  <IconOpenFile size={18} />
                  <span>打开文件</span>
                  <kbd className="kbd">Ctrl O</kbd>
                </button>
              </div>
            </div>

            {browsing ? (
              <div className="browse-head">
                <p className="browse-hint">在最近记录与收藏中搜索文件名、扩展名或目录</p>
                <button type="button" className="link-btn" onClick={clearFilters}>
                  清除筛选
                </button>
              </div>
            ) : null}

            {/* 续读卡片（仅非浏览态：前 3 条） */}
            {!browsing && continueCards.length > 0 ? (
              <section className="continue-section" aria-label="继续阅读">
                <div className="continue-grid">
                  {continueCards.map((entry) => (
                    <ContinueCard
                      key={entry.path}
                      entry={entry}
                      fav={isFavorite(entry.path)}
                      variant="continue"
                      now={now}
                      onOpen={() => onOpenRecent(entry.path)}
                      onToggleFav={() => toggleFav(entry)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {/* 最近列表 / 网格（浏览态为单一结果列表） */}
            {rows.length > 0 ? (
              <section className={`recent-section ${browsing ? "is-browsing" : ""}`} aria-label="最近文件">
                <div className="recent-head">
                  {!browsing ? <h2 className="recent-title">最近文件</h2> : null}
                  <div className="recent-head-actions">
                    <ViewSwitch homeView={prefs.homeView} onSet={(v) => updatePrefs({ homeView: v })} />

                    {!favoritesOnly ? (
                      confirmClear ? (
                        <span className="clear-confirm">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={onConfirmClear}
                          >
                            确认清空 {recent.length} 条记录
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-sm"
                            onClick={() => setConfirmClear(false)}
                          >
                            取消
                          </button>
                        </span>
                      ) : (
                        <HomeMenu
                          ariaLabel="最近文件操作"
                          trigger={<IconMore size={17} />}
                          items={[
                            {
                              key: "clear",
                              label: "清空记录",
                              danger: true,
                              onClick: () => setConfirmClear(true),
                            },
                          ]}
                        />
                      )
                    ) : null}
                  </div>
                </div>

                {prefs.homeView === "grid" || favoritesOnly ? (
                  <div className="continue-grid">
                    {rows.map((entry) => (
                      <ContinueCard
                        key={entry.path}
                        entry={entry}
                        fav={isFavorite(entry.path)}
                        variant="grid"
                        now={now}
                        onOpen={() => onOpenRecent(entry.path)}
                        onToggleFav={() => toggleFav(entry)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="recent-table">
                    <div className="recent-head-row">
                      <span className="recent-h-name">名称</span>
                      <span className="recent-h-dir">所在位置</span>
                      <span className="recent-h-time">上次打开</span>
                      <span aria-hidden="true" />
                    </div>
                    {rows.map((entry) => (
                      <RecentRow
                        key={entry.path}
                        entry={entry}
                        fav={isFavorite(entry.path)}
                        favMode={favoritesOnly}
                        visible={visible}
                        now={now}
                        onOpen={() => onOpenRecent(entry.path)}
                        onToggleFav={() => toggleFav(entry)}
                        onRemoveRecent={() => onRemoveRecent(entry.path)}
                        onRemoveFav={() => removeFavorite(entry.path)}
                      />
                    ))}
                  </div>
                )}
              </section>
            ) : null}

            {/* 空态 / 无结果 */}
            {visible.length === 0 ? (
              browsing ? (
                <div className="recent-empty browse-empty">
                  <div className="empty-icon">
                    <IconSearchEmpty />
                  </div>
                  <b>没有找到匹配的文件</b>
                  <span>换个关键词，或清除当前筛选条件再试。</span>
                  <button type="button" className="btn btn-ghost" onClick={clearFilters}>
                    清除筛选
                  </button>
                </div>
              ) : favoritesOnly ? (
                <div className="recent-empty">
                  <div className="empty-icon">
                    <IconBookmark size={26} />
                  </div>
                  <b>还没有收藏的文件</b>
                  <span>在最近文件或搜索结果的「⋯」菜单里选择收藏，常用文件会出现在这里。</span>
                </div>
              ) : recent.length === 0 ? (
                <div className="recent-empty">
                  <div className="empty-icon">
                    <IconOpenFile size={26} />
                  </div>
                  <b>{favs.length > 0 ? "最近记录已清空" : "还没有最近打开的文档"}</b>
                  <span>
                    {favs.length > 0
                      ? "收藏的文件仍保留在左侧「收藏」中；新打开的文件会重新出现在这里。"
                      : "成功打开并显示的文件才会出现在这里；失败的打开不会留下记录。也可以把文件直接拖进窗口。"}
                  </span>
                  {favs.length === 0 && onOpenDemo ? (
                    <button type="button" className="link-btn" onClick={onOpenDemo}>
                      没有现成文件？打开示例 Markdown
                    </button>
                  ) : null}
                </div>
              ) : null
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function IconSearchEmpty() {
  return (
    <svg width="26" height="26" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="4.8" />
      <path d="m11.7 11.7 3.4 3.4" />
    </svg>
  );
}
