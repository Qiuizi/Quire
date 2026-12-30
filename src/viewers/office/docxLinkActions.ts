import { ipcM3 } from "../../services/ipcM3";
import type { DocxBlock, DocxBookmark, DocxHyperlink, DocxLinkTarget, DocxPatch } from "../../services/contractM3";
import { getDocxEdit, setDocxEdit, pushDocxPatch } from "../../stores/docxEditStore";
import { toast } from "../../stores/notificationStore";
import { systemApi } from "./docxLinkRuntime";

export function validateLinkAddress(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const url = raw.trim();
  if (!/^(https?:\/\/[^\s]+|mailto:[^\s@]+@[^\s]+)$/i.test(url)) return { ok: false, reason: "只支持 http、https、mailto 链接和文档内位置" };
  return { ok: true, url };
}
export function allowedLinkScheme(url: string): boolean { return validateLinkAddress(url).ok; }
export function linkTextForRange(text: string, charStart: number, charEnd: number): string {
  return Array.from(text).slice(charStart, charEnd).join("");
}
export function normalizeRange(start: number, end: number, len: number): { charStart: number; charEnd: number } {
  const a = Math.max(0, Math.min(len, start)); const b = Math.max(0, Math.min(len, end));
  return { charStart: Math.min(a, b), charEnd: Math.max(a, b) };
}
export function charRangeFromSelection(root: HTMLElement): { charStart: number; charEnd: number; text: string } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.commonAncestorContainer)) return null;
  const pre = document.createRange(); pre.selectNodeContents(root); pre.setEnd(r.startContainer, r.startOffset);
  const start = pre.toString().length;
  const mid = r.toString().length;
  return { charStart: start, charEnd: start + mid, text: r.toString() };
}
export function hyperlinkAt(block: DocxBlock, offset: number): DocxHyperlink | null {
  return (block.hyperlinks ?? []).find((h) => offset >= h.charStart && offset < h.charEnd) ?? null;
}
export function buildSetLinkPatch(block: DocxBlock, charStart: number, charEnd: number, target: DocxLinkTarget, text?: string): DocxPatch {
  return { type: "setHyperlink", paragraphIndex: block.paragraphIndex, baseTextHash: block.textHash, charStart, charEnd, target, ...(text != null ? { text } : {}) };
}
export function buildRemoveLinkPatch(block: DocxBlock, charStart: number, charEnd: number): DocxPatch {
  return { type: "removeHyperlink", paragraphIndex: block.paragraphIndex, baseTextHash: block.textHash, charStart, charEnd };
}
export async function applyDocxLinkPatch(patch: DocxPatch): Promise<boolean> {
  const cur = getDocxEdit();
  if (!cur.session) return false;
  if (!cur.session.editable) { toast("当前会话为只读，无法修改链接"); return false; }
  try {
    const res = await ipcM3.docxApplyPatches(cur.session.sessionId, [patch]);
    const changed = new Map(res.changed.map((x) => [x.paragraphIndex, x]));
    setDocxEdit({ blocks: cur.blocks.map((x) => changed.get(x.paragraphIndex) ?? x), dirty: true, saveState: "idle" });
    pushDocxPatch(patch);
    return true;
  } catch (e) {
    const err = e as { code?: string; details?: { reason?: string } };
    if (err.details?.reason === "unsupportedLinkScheme") toast("只支持 http、https、mailto 链接和文档内位置");
    else if (err.details?.reason === "bookmarkNotFound") toast("文档中找不到这个位置");
    else if (err.code === "NOT_FOUND") toast("编辑会话已失效，请重新进入编辑");
    else if (err.code === "CONFLICT") toast("文档内容已变化，请重新打开编辑会话后再试");
    else toast("链接修改未应用");
    return false;
  }
}
export async function openDocxLink(target: DocxLinkTarget): Promise<void> {
  if (target.kind === "anchor") {
    const st = getDocxEdit();
    const b = st.blocks.find((x) => (x as DocxBlock & { bookmarkNames?: string[] }).bookmarkNames?.includes(target.bookmark));
    if (b) { setDocxEdit({ selectedIndex: b.paragraphIndex }); document.querySelector<HTMLElement>(`.m3-docx-block[data-paragraph-index="${b.paragraphIndex}"]`)?.scrollIntoView({ block: "center" }); }
    return;
  }
  if (!window.confirm(`将在系统浏览器中打开 ${target.url}？`)) return;
  await systemApi.openExternal(target.url).catch(() => toast("无法打开系统浏览器"));
}
export async function loadDocxBookmarks(): Promise<DocxBookmark[] | null> {
  const st = getDocxEdit();
  if (!st.session) return null;
  try { return await ipcM3.docxListBookmarks(st.session.sessionId); }
  catch (e) { if ((e as { code?: string })?.code === "NOT_FOUND") toast("编辑会话已失效，书签列表为空"); return null; }
}

