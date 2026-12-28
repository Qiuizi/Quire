import { loadExternalVersion, saveTab, saveTabAsCopy, useEditState } from "../../stores/editStore";

/** 外部修改 / 保存冲突提示条：在用户明确选择前不覆盖磁盘文件。 */
export default function ExternalChangeBanner({ tabId }: { tabId: string }) {
  const edit = useEditState(tabId);
  const showConflict = edit.saveState === "conflict" && !edit.externalFingerprint;
  const showExternal = !!edit.externalFingerprint;
  if (!showConflict && !showExternal) return null;

  return (
    <div className="m2-banner" role="alert">
      <span className="m2-banner-text">
        {showConflict
          ? "磁盘文件已被外部修改，保存被阻止。你的修改仍在本地草稿区，未写入原文件。"
          : "检测到文件在磁盘上被其他应用修改。"}
      </span>
      <button
        type="button"
        className="m2-btn danger"
        onClick={() => {
          if (window.confirm("覆盖磁盘上的外部版本？当前磁盘内容会先备份到本地备份区，再写入你的版本。")) {
            void saveTab(tabId, "overwriteAfterConflict");
          }
        }}
      >
        覆盖
      </button>
      <button type="button" className="m2-btn" onClick={() => void loadExternalVersion(tabId)}>
        载入外部版本
      </button>
      <button type="button" className="m2-btn" onClick={() => void saveTabAsCopy(tabId)}>
        另存为副本
      </button>
    </div>
  );
}