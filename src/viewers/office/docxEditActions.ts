import { ipcM3 } from "../../services/ipcM3";
import { isTauri, pickSavePath } from "../../services/system";
import type { DocxBlock, DocxPatch } from "../../services/contractM3";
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
    setDocxEdit({ blocks: cur.blocks.map((x) => changed.get(x.paragraphIndex) ?? x), dirty: true, saveState: "idle" });
    pushDocxPatch(patch);
    if (res.warnings.includes("listLevelLimit")) toast("最多 9 级");
    return true;
  } catch (e) {
    const err = e as { code?: string; details?: { reason?: string } };
    if (err.code === "INVALID_ARGUMENT" && err.details?.reason === "notListParagraph") {
      /* Tab falls back to normal input; callers handle via thrown marker. */
    } else if (err.code === "CONFLICT") {
      toast("文档内容已变化，请重新打开编辑会话后再试");
    } else if (err.code === "INVALID_ARGUMENT" && err.details?.reason === "unsupportedLinkScheme") {
      toast("只支持 http、https、mailto 链接和文档内位置");
    } else if (err.code === "INVALID_ARGUMENT" && err.details?.reason === "bookmarkNotFound") {
      toast("文档中找不到这个位置");
    } else if (err.code === "INVALID_ARGUMENT" && err.details?.reason === "marginTooLarge") {
      toast("页边距过大，左右之和需小于页宽，上下之和需小于页高");
    } else if (err.code === "NOT_FOUND") {
      toast("编辑会话已失效，请重新进入编辑");
    } else {
      toast(err.code === "DOCX_READ_ONLY_NODE" ? "此区域包含复杂对象，已保持只读" : "修改未应用");
    }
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

/* v0.4.0 H: DOCX list editing (single selected paragraph; table-cell paragraphs are ordinary blocks). */
export const DOCX_LIST_MAX_LEVEL = 9;
export type DocxListAction = "bullet" | "numbered" | "none" | "restart" | "continue";
export function listPatchFor(block: DocxBlock, action: DocxListAction): DocxPatch | null {
  const base = { paragraphIndexes: [block.paragraphIndex], baseTextHashes: [block.textHash] };
  if (action === "bullet" || action === "numbered" || action === "none") {
    return { type: "setList", ...base, listKind: action, ...(action === "numbered" ? { numberingMode: "continue" as const } : {}) };
  }
  if (!block.list || block.list.listKind !== "numbered") return null;
  return { type: "setList", ...base, listKind: "numbered", numberingMode: action };
}
export function docxApplyList(action: DocxListAction): void {
  const edit = getDocxEdit();
  const b = targetBlock();
  if (!b) return;
  const patch = listPatchFor(b, action);
  if (!patch) return;
  if (!edit.session?.editable) { toast("当前会话为只读，无法修改列表"); return; }
  void applyDocxPatch(patch);
}
export function docxChangeListLevel(delta: -1 | 1): boolean {
  const edit = getDocxEdit();
  const b = targetBlock();
  if (!b || !b.list) return false;
  if (!edit.session?.editable) return false;
  const next = b.list.level + delta;
  if (next < 0 || next >= DOCX_LIST_MAX_LEVEL) { toast("最多 9 级"); return true; }
  void applyDocxPatch({ type: "changeListLevel", paragraphIndexes: [b.paragraphIndex], baseTextHashes: [b.textHash], delta });
  return true;
}
export function selectedListKind(blocks: DocxBlock[], selectedIndex: number): "bullet" | "numbered" | "none" {
  const b = blocks.find((x) => x.paragraphIndex === selectedIndex);
  return b?.list?.listKind ?? "none";
}
export function canRestartNumbering(blocks: DocxBlock[], selectedIndex: number): boolean {
  const b = blocks.find((x) => x.paragraphIndex === selectedIndex);
  return b?.list?.listKind === "numbered";
}

/** Visible list marker labels for editing mode: bullets by level, numbered counters per numId. */
export function docxListMarkerLabels(blocks: DocxBlock[]): Map<number, string> {
  const counters = new Map<string, number>();
  const out = new Map<number, string>();
  for (const b of blocks) {
    if (!b.list) continue;
    const level = Math.max(0, b.list.level ?? 0);
    if (b.list.listKind === "numbered") {
      const key = `n:${b.list.numId}`;
      const n = (counters.get(key) ?? 0) + 1;
      counters.set(key, n);
      out.set(b.paragraphIndex, `${n}.`);
    } else {
      out.set(b.paragraphIndex, level >= 2 ? "▪" : level === 1 ? "◦" : "•");
    }
  }
  return out;
}


import type { DocxSectionSetup } from "../../services/contractM3";
import { pageMarginPatch, type MarginValues } from "./docxPageActions";
export async function docxLoadPageSetup(): Promise<DocxSectionSetup[] | null> {
  const cur = getDocxEdit();
  if (!cur.session) return null;
  try { const r = await ipcM3.docxGetPageSetup(cur.session.sessionId); return r.sections; }
  catch (e) { if ((e as { code?: string })?.code === "NOT_FOUND") toast("编辑会话已失效，页面设置为空"); return null; }
}
export async function docxApplyPageMargins(applyTo: "section" | "document", sectionIndex: number, v: MarginValues): Promise<boolean> {
  const cur = getDocxEdit();
  if (!cur.session) return false;
  if (!cur.session.editable) { toast("当前会话为只读，无法修改页边距"); return false; }
  try {
    await ipcM3.docxApplyPatches(cur.session.sessionId, [pageMarginPatch(applyTo, sectionIndex, v)]);
    setDocxEdit({ dirty: true, saveState: "idle" });
    return true;
  } catch (e) {
    const err = e as { code?: string; details?: { reason?: string } };
    if (err.details?.reason === "marginTooLarge") toast("页边距过大，左右之和需小于页宽，上下之和需小于页高");
    else if (err.code === "NOT_FOUND") toast("编辑会话已失效，页面设置为空");
    else toast("页边距修改未应用");
    return false;
  }
}
