import { useEffect, useState } from "react";
import type { AdapterRuntime } from "../viewers/adapter";
import type { LibraryItem } from "../library/model";
import { formatSize, kindMeta, legacyKind } from "../lib/kind";
import { pdfMetaOf, textMetaOf } from "../services/contract";
import { toggleFavorite } from "../lib/favorites";
import { IconStar, IconStarFilled } from "../components/icons";
import { openPath } from "../stores/workspaceStore";
import { useTabView } from "../stores/viewerStore";

function folderTail(dir: string): string {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.length === 0 ? "—" : parts.slice(-2).join("\\");
}

export default function DocumentInfoPanel({
  tabId,
  adapter,
  item,
}: {
  tabId: string | null;
  adapter: AdapterRuntime | null;
  item?: LibraryItem | null;
}) {
  if (!tabId && item) return <LibraryInfo item={item} />;
  if (!adapter) return <div className="insp-empty">没有可显示的文档信息</div>;
  return <DocInfo adapter={adapter} tabId={tabId} />;
}

function LibraryInfo({ item }: { item: LibraryItem }) {
  const fav = item.favorite;
  const meta = kindMeta(legacyKind(item.kind));
  const dir = item.path.replace(/[\\/]+$/, "");
  const dirOnly = dir.slice(0, Math.max(dir.lastIndexOf("\\"), dir.lastIndexOf("/")));
  return (
    <div className="insp-body">
      <div className="insp-file-head">
        <div className={`insp-cover-mini`} data-kind={item.kind}>
          <span>{meta.label}</span>
        </div>
        <div className="insp-file-text">
          <div className="insp-file-name" title={item.name}>{item.name}</div>
          <div className="insp-file-sub">{meta.cn}</div>
        </div>
      </div>
      <dl className="insp-kv">
        <dt>类型</dt><dd>{meta.cn}</dd>
        <dt>大小</dt><dd>{item.size > 0 ? formatSize(item.size) : "—"}</dd>
        <dt>文件夹</dt><dd title={dirOnly}>{folderTail(dirOnly)}</dd>
        {item.position ? <><dt>上次位置</dt><dd>{item.position}</dd></> : null}
        <dt>状态</dt><dd>{item.open ? "正在阅读" : item.favorite ? "已收藏" : "未打开"}</dd>
      </dl>
      <div className="insp-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void openPath(item.path)}>
          打开文档
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            toggleFavorite({ path: item.path, name: item.name, kind: item.kind, size: item.size, dir: dirOnly })
          }
        >
          {fav ? <IconStarFilled size={13} /> : <IconStar size={13} />}
          <span>{fav ? "取消收藏" : "收藏"}</span>
        </button>
      </div>
    </div>
  );
}

interface ExtraWarnings {
  unmapped?: () => boolean;
  fallback?: (page: number) => boolean;
}

function DocInfo({ adapter, tabId }: { adapter: AdapterRuntime; tabId: string | null }) {
  const view = useTabView(tabId);
  const [ver, setVer] = useState(0);
  useEffect(() => adapter.subscribe(() => setVer((v) => v + 1)), [adapter]);
  void ver;

  const h = adapter.handle;
  const name = h.path.split(/[\\/]/).pop() || h.path;
  const meta = kindMeta(legacyKind(h.kind));
  const pdf = pdfMetaOf(h.meta);
  const txt = textMetaOf(h.meta);
  const extra = adapter as unknown as ExtraWarnings;
  const unmapped = !!extra.unmapped?.();
  const fallback = tabId != null && view.page != null && !!extra.fallback?.(view.page);

  return (
    <div className="insp-body">
      <div className="insp-file-head">
        <div className="insp-cover-mini" data-kind={legacyKind(h.kind)}>
          <span>{meta.label}</span>
        </div>
        <div className="insp-file-text">
          <div className="insp-file-name" title={name}>{name}</div>
          <div className="insp-file-sub">{meta.cn}</div>
        </div>
      </div>
      <dl className="insp-kv">
        <dt>类型</dt><dd>{meta.cn}</dd>
        <dt>大小</dt><dd>{h.sizeBytes > 0 ? formatSize(h.sizeBytes) : "—"}</dd>
        {pdf ? (
          <>
            <dt>页数</dt><dd>{pdf.pageCount}</dd>
            <dt>引擎</dt><dd>{pdf.engine === "hayro-lopdf" ? "纯 Rust（hayro + lopdf）" : pdf.engine}</dd>
            <dt>PDF 版本</dt><dd>{pdf.pdfVersion || "—"}</dd>
            <dt>加密</dt><dd>{pdf.encrypted ? "是" : "否"}</dd>
          </>
        ) : null}
        {txt ? (
          <>
            <dt>编码</dt><dd>{txt.encoding}</dd>
            <dt>行数</dt><dd>{txt.lineCount}</dd>
          </>
        ) : null}
      </dl>
      {extra.unmapped ? (
        <div className="insp-hints">
          {fallback ? <div className="insp-hint">此页无法按位置选中文字</div> : null}
          {unmapped ? <div className="insp-hint">部分文字无法识别，搜索结果可能不全</div> : null}
        </div>
      ) : null}
    </div>
  );
}