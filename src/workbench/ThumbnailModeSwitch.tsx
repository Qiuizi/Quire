import type { AdapterRuntime } from "../viewers/adapter";
import { baseFileName } from "../services/exportNaming";
import {
  enterPageOps,
  requestExitPageOps,
  usePageOps,
} from "../viewers/pdf/pageops/pageOpsModel";

/** Slot 3 top segment: [缩略图 | 页面管理]. Encrypted PDFs disable page management with a reason. */
export default function ThumbnailModeSwitch({
  tabId,
  adapter,
}: {
  tabId: string;
  adapter: AdapterRuntime;
}) {
  const s = usePageOps(tabId);
  const allowed = s.permStatus === "ready" && !!s.perm?.pageOpsAllowed;
  const reason =
    s.permStatus === "loading" || s.permStatus === "idle"
      ? "正在检查 PDF 页面操作权限…"
      : s.perm?.encrypted
        ? "加密 PDF 不支持页面管理"
        : s.perm?.reason === "preview"
          ? "浏览器预览不支持页面管理"
          : s.permError
            ? `页面管理不可用：${s.permError}`
            : "页面管理不可用";
  return (
    <div className="thumb-mode-switch" role="tablist" aria-label="侧栏模式">
      <button
        type="button"
        role="tab"
        aria-selected={!s.active}
        className={`thumb-mode-btn${!s.active ? " is-active" : ""}`}
        onClick={() => { if (s.active) void requestExitPageOps(tabId, baseFileName(adapter.handle.path)); }}
      >
        缩略图
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={s.active}
        disabled={!allowed && !s.active}
        title={allowed || s.active ? "多列缩略图网格：重排 / 旋转 / 删除 / 合并 / 拆分" : reason}
        className={`thumb-mode-btn${s.active ? " is-active" : ""}`}
        onClick={() => { if (!s.active) void enterPageOps(tabId, adapter); }}
      >
        页面管理
      </button>
    </div>
  );
}