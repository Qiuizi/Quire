import { bookmarksStore } from "../lib/bookmarks";
import { favoritesStore } from "../lib/favorites";
import { progressStore, repairCorruptProgress, retryProgress } from "../lib/progress";
import { toast } from "../stores/notificationStore";

/** Non-blocking banner when local storage writes fail or reading progress data is corrupt. */
export default function StorageBanner() {
  const prog = progressStore.useStatus();
  const bm = bookmarksStore.useStatus();
  const fav = favoritesStore.useStatus();
  const otherUnsaved = bm.dirty || fav.dirty;
  const progUnsaved = prog.dirty && !prog.corrupt;
  const progCorrupt = prog.corrupt;
  if (!otherUnsaved && !progUnsaved && !progCorrupt) return null;

  const retryAll = () => {
    retryProgress();
    bookmarksStore.retry();
    favoritesStore.retry();
  };
  const repair = () => {
    const res = repairCorruptProgress();
    toast(res.ok ? "已备份损坏的进度原始数据，并建立新的进度记录" : `进度修复失败${res.error ? `：${res.error}` : ""}`);
  };

  return (
    <div className="unsaved-banner" role="status" aria-live="polite" data-testid="unsaved-notice">
      {otherUnsaved ? (
        <div className="unsaved-line">
          <span>本地保存失败：更改仅保留在本次会话，未写入磁盘。请检查磁盘空间或权限。</span>
          <button type="button" className="banner-btn" data-testid="retry-save" onClick={retryAll}>重试保存</button>
        </div>
      ) : null}
      {progUnsaved ? (
        <div className="unsaved-line" data-testid="progress-unsaved-notice">
          <span>
            {prog.readBlocked
              ? "阅读进度未保存：读取旧记录失败，已暂停写入以保护其他文档的进度；当前阅读位置仅保留在本次会话。"
              : "阅读进度未保存：当前阅读位置仅保留在本次会话，未写入磁盘。"}
          </span>
          <button type="button" className="banner-btn" data-testid="retry-save" onClick={retryAll}>重试保存</button>
        </div>
      ) : null}
      {progCorrupt ? (
        <div className="unsaved-line" data-testid="progress-recovery-notice">
          <span>阅读进度数据损坏，原始内容已保留、尚未覆盖。可先备份原始数据，再重置为新的进度表。</span>
          <button type="button" className="banner-btn" data-testid="progress-repair" onClick={repair}>备份并重置进度</button>
        </div>
      ) : null}
    </div>
  );
}