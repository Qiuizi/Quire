import { ipcM3 } from "../../services/ipcM3";
import { isTauri, pickSavePath } from "../../services/system";
import type { DocxPatch } from "../../services/contractM3";
import { getDocxEdit, guardReadOnlyPatch, selectedDocxBlock, setDocxEdit, pushDocxPatch } from "../../stores/docxEditStore";
import { showDialog, toast } from "../../stores/notificationStore";
import { savedToast } from "../../lib/savePaneToast";
import type { AdapterRuntime } from "../adapter";

function applySaveResult(res: { targetPath: string; fingerprint: string; warnings: string[] }) {
  const cur = getDocxEdit();
  if (cur.session) {
    setDocxEdit({
      session: { ...cur.session, fingerprint: res.fingerprint },
      patches: [],
      dirty: false,
      saveState: "saved",
    });
  }
  const tabId = cur.activeTabId ?? "";
  toast(savedToast(tabId, res.targetPath ? res.targetPath.split(/[\\/]/).pop() : undefined));
  if (res.warnings.length > 0) toast(`保存提示：${res.warnings[0]}`);
}

/** Default DOCX save path: docx_save_as. Never overwrites the source. */
export async function docxSaveAsFlow(adapter: AdapterRuntime): Promise<boolean> {
  const cur = getDocxEdit();
  if (!cur.session) return false;
  const base = adapter.handle.path.split(/[\\/]/).pop() ?? "document.docx";
  const def = base.replace(/\.docx$/i, "") + "-已编辑.docx";
  if (!isTauri) { toast("浏览器预览不写入 DOCX 文件"); return false; }
  const target = await pickSavePath(def, [{ name: "Word 文档", extensions: ["docx"] }]);
  if (!target) return false;
  setDocxEdit({ saveState: "saving" });
  try {
    const res = await ipcM3.docxSaveAs(cur.session.sessionId, target, false);
    applySaveResult(res);
    return true;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "TARGET_EXISTS") {
      toast("目标文件已存在，请换一个文件名");
    } else {
      toast("保存失败，原文件未改动");
    }
    setDocxEdit({ saveState: "failed" });
    return false;
  }
}

/** Explicit overwrite: second confirmation defaults to cancel. */
export async function docxOverwriteFlow(): Promise<boolean> {
  const cur = getDocxEdit();
  if (!cur.session) return false;
  if (!cur.session.overwriteAllowed) {
    toast("当前文档已设置只读保护，请使用另存为新文档");
    return false;
  }
  return new Promise((resolve) => {
    showDialog({
      title: "覆盖原 DOCX 文件？",
      description: "将先创建备份，再写回原文件；如校验失败会保留原文件。",
      buttons: [
        { label: "取消", onClick: () => resolve(false) },
        {
          label: "确认覆盖原文件",
          onClick: () => {
            void (async () => {
              setDocxEdit({ saveState: "saving" });
              try {
                const res = await ipcM3.docxOverwrite(cur.session!.sessionId, cur.session!.fingerprint, true);
                applySaveResult(res);
                resolve(true);
              } catch {
                toast("覆盖保存失败，原文件未改动");
                setDocxEdit({ saveState: "failed" });
                resolve(false);
              }
            })();
          },
        },
      ],
    });
  });
}

/** Apply a property-level patch to the currently selected DOCX block. */
export async function applyDocxPatch(patch: DocxPatch): Promise<boolean> {
  const cur = getDocxEdit();
  if (!cur.session) return false;
  const guard = guardReadOnlyPatch(cur.blocks, patch);
  if (!guard.ok) {
    toast("此区域包含复杂排版对象，为保护原件已设为只读");
    return false;
  }
  try {
    const res = await ipcM3.docxApplyPatches(cur.session.sessionId, [patch]);
    const changed = new Map(res.changed.map((x) => [x.paragraphIndex, x]));
    setDocxEdit({ blocks: cur.blocks.map((x) => changed.get(x.paragraphIndex) ?? x) });
    pushDocxPatch(patch);
    return true;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    toast(code === "DOCX_READ_ONLY_NODE" ? "此区域包含复杂对象，已保持只读" : "修改未应用");
    return false;
  }
}

function targetBlock() {
  return selectedDocxBlock(getDocxEdit());
}

export function docxApplyStyle(styleId: string): void {
  const b = targetBlock();
  if (!b) return;
  void applyDocxPatch({ type: "setParagraphStyle", paragraphIndex: b.paragraphIndex, baseTextHash: b.textHash, styleId });
}

export function docxApplyRunToggle(kind: "bold" | "italic" | "underline"): void {
  const b = targetBlock();
  if (!b) return;
  const run = b.runs.find((r) => r[kind]) ?? b.runs[0];
  const next = run ? !run[kind] : true;
  const len = Array.from(b.text).length;
  const patch: DocxPatch = {
    type: "setRunStyle",
    paragraphIndex: b.paragraphIndex,
    baseTextHash: b.textHash,
    charStart: run?.charStart ?? 0,
    charEnd: run?.charEnd ?? len,
    [kind]: next,
  };
  void applyDocxPatch(patch);
}

export function docxApplyStrike(): void {
  const b = targetBlock();
  if (!b) return;
  const len = Array.from(b.text).length;
  void applyDocxPatch({
    type: "setRunFormat", paragraphIndex: b.paragraphIndex, baseTextHash: b.textHash,
    charStart: 0, charEnd: len, strike: true,
  });
}

export function docxApplyAlign(align: "left" | "center" | "right" | "both"): void {
  const b = targetBlock();
  if (!b) return;
  void applyDocxPatch({
    type: "setParagraphFormat", paragraphIndex: b.paragraphIndex, baseTextHash: b.textHash, align,
  });
}
