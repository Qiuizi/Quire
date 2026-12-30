import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { ipcM3 } from "../../services/ipcM3";
import type { DocxBlock, DocxEditSession, DocxPatch } from "../../services/contractM3";
import { getDocxEdit, guardReadOnlyPatch, resetDocxEdit, setDocxEdit, setDocxSelectedIndex, useDocxEdit, pushDocxPatch } from "../../stores/docxEditStore";
import { toast } from "../../stores/notificationStore";
import DocxReadOnlyLock from "./DocxReadOnlyLock";
import { docxApplyList, docxChangeListLevel, docxListMarkerLabels, docxOverwriteFlow, docxSaveAsFlow, type DocxListAction } from "./docxEditActions";
import { applyDocxLinkPatch, buildRemoveLinkPatch, buildSetLinkPatch, charRangeFromSelection, hyperlinkAt, linkTextForRange, loadDocxBookmarks, openDocxLink, validateLinkAddress } from "./docxLinkActions";
import { getFocusedTabId } from "../../stores/splitStore";
import { docxBlockEditable, docxTextSegments } from "./docxBlockModel";
import { groupDocxTableCells } from "./docxTableGroups";

/** M3-C DOCX property-only editor: chunked DocxBlock list, 5s draft sync, save-as default. */
export default function DocxEditor() {
  const adapter = useCurrentAdapter();
  const state = useDocxEdit();
  const [loading, setLoading] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [linkDlg, setLinkDlg] = useState<{ index: number; start: number; end: number; text: string; url: string; mode: "external" | "anchor"; bookmark: string; error: string } | null>(null);
  const [bookmarks, setBookmarks] = useState<{ name: string; paragraphIndex: number }[]>([]);
  const sessionRef = useRef<DocxEditSession | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const session = await ipcM3.docxEditOpen(adapter.handle.docId, adapter.handle.rev);
        if (!alive) return;
        sessionRef.current = session;
        const page = await ipcM3.docxReadBlocks(session.sessionId, 0, Math.min(200, session.blockCount));
        if (!alive) return;
        setDocxEdit({ session, blocks: page.blocks, patches: [], history: [], historyIndex: -1, dirty: false, saveState: "idle" });
      } catch (e) {
        const code = (e as { code?: string })?.code;
        toast(code === "DOCX_VALIDATION_FAILED" ? "DOCX 无法进入编辑，已保留只读阅读" : "DOCX 编辑会话打开失败");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      const s = sessionRef.current;
      if (s) void ipcM3.docxEditClose(s.sessionId).catch(() => undefined);
      resetDocxEdit();
    };
  }, [adapter]);

  useEffect(() => {
    if (!state.session || !state.dirty) return;
    const timer = window.setInterval(() => {
      const cur = getDocxEdit();
      if (cur.session && cur.dirty) void ipcM3.docxDraftPut(cur.session.sessionId).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [state.session, state.dirty]);

  /* Ctrl+S defaults to docx_save_as; Ctrl+Shift+S overwrite. H: Ctrl+Shift+8/7 lists, Tab/Shift+Tab levels, right-click menu. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "Digit8" || e.key === "*")) { e.preventDefault(); e.stopPropagation(); docxApplyList("bullet"); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "Digit7" || e.key === "&")) { e.preventDefault(); e.stopPropagation(); docxApplyList("numbered"); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); e.stopPropagation(); window.dispatchEvent(new CustomEvent("quire:docx-link-open")); return; }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) void docxOverwriteFlow();
      else void docxSaveAsFlow(adapter);
    };
    const onListKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      const st = getDocxEdit();
      const b = st.blocks.find((x) => x.paragraphIndex === st.selectedIndex);
      if (!b?.list) return;
      e.preventDefault(); e.stopPropagation();
      docxChangeListLevel(e.shiftKey ? -1 : 1);
    };
    const onCtx = (ev: MouseEvent) => {
      if (getFocusedTabId() !== adapter.handle.tabId) return;
      const t = ev.target as HTMLElement | null;
      const blockEl = t?.closest(".m3-docx-block");
      if (!t?.closest(".m3-docx-editable") || !blockEl) return;
      ev.preventDefault();
      const idx = Number(blockEl.getAttribute("data-paragraph-index"));
      if (Number.isFinite(idx)) setDocxSelectedIndex(idx);
      const r = blockEl.getBoundingClientRect();
      setCtxMenu({ x: r.left + 8, y: r.top + 6 });
    };
    const closeCtx = () => setCtxMenu(null);
    window.addEventListener("keydown", onKey, true);
    const onLinkOpen = () => {
      const st = getDocxEdit();
      const b = st.blocks.find((x) => x.paragraphIndex === st.selectedIndex) ?? st.blocks.find(docxBlockEditable);
      if (!b) return;
      const root = document.querySelector<HTMLElement>(`.m3-docx-block[data-paragraph-index="${b.paragraphIndex}"] .m3-docx-editable`);
      const picked = root ? charRangeFromSelection(root) : null;
      const hl = picked ? hyperlinkAt(b, picked.charStart) : (b.hyperlinks?.[0] ?? null);
      const start = picked?.charStart ?? hl?.charStart ?? 0;
      const end = picked?.charEnd ?? hl?.charEnd ?? Array.from(b.text).length;
      if (end <= start) { toast("请先选中要添加链接的文字"); return; }
      const target = hl?.target ?? (b.hyperlinks?.find((h) => h.charStart === start)?.target ?? null);
      const text = picked?.text ?? linkTextForRange(b.text, start, end);
      setLinkDlg({ index: b.paragraphIndex, start, end, text, url: target?.kind === "external" ? target.url : "", mode: target?.kind === "anchor" ? "anchor" : "external", bookmark: target?.kind === "anchor" ? target.bookmark : "", error: "" });
      void loadDocxBookmarks().then((list) => { if (list) setBookmarks(list); else setBookmarks([]); });
    };
    window.addEventListener("quire:docx-link-open", onLinkOpen);
    window.addEventListener("keydown", onListKey, true);
    document.addEventListener("contextmenu", onCtx);
    window.addEventListener("pointerdown", closeCtx);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("quire:docx-link-open", onLinkOpen);
      window.removeEventListener("keydown", onListKey, true);
      document.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("pointerdown", closeCtx);
    };
  }, [adapter]);

  useEffect(() => {
    const css = (window as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
    const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!css?.highlights || !H) return;
    const ranges: Range[] = [];
    for (const b of state.blocks) {
      if (!b.hyperlinks?.length) continue;
      const root = document.querySelector<HTMLElement>(`.m3-docx-block[data-paragraph-index="${b.paragraphIndex}"] .m3-docx-editable`);
      const node = root?.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      const len = node.textContent?.length ?? 0;
      for (const h of b.hyperlinks) {
        const r = document.createRange();
        r.setStart(node, Math.min(len, h.charStart)); r.setEnd(node, Math.min(len, h.charEnd));
        ranges.push(r);
      }
    }
    if (ranges.length) css.highlights.set("docx-links", new H(...ranges)); else css.highlights.delete("docx-links");
  }, [state.blocks]);

  /* Editing mode list markers: bullets by level, numbered counters per list instance. */
  const listMarkers = useMemo(() => docxListMarkerLabels(state.blocks), [state.blocks]);
  const grouped = useMemo(() => groupDocxTableCells(state.blocks), [state.blocks]);

  const editBlock = async (b: DocxBlock, text: string) => {
    if (!state.session) return;
    const patch: DocxPatch = { type: "replaceText", paragraphIndex: b.paragraphIndex, baseTextHash: b.textHash, text };
    const guard = guardReadOnlyPatch(state.blocks, patch);
    if (!guard.ok) { toast("此区域为只读复杂节点，已拦截编辑"); return; }
    try {
      const res = await ipcM3.docxApplyPatches(state.session.sessionId, [patch]);
      const changed = new Map(res.changed.map((x) => [x.paragraphIndex, x]));
      setDocxEdit({ blocks: state.blocks.map((x) => changed.get(x.paragraphIndex) ?? x) });
      pushDocxPatch(patch);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      toast(code === "DOCX_READ_ONLY_NODE" ? "此区域包含复杂排版对象，为保护原件已设为只读" : "修改未应用，原文件未动");
    }
  };

  if (loading) return <div className="docx-editor-loading">正在载入 DOCX 编辑会话…</div>;
  if (!state.session) return <div className="docx-editor-loading">无法进入 DOCX 编辑，请阅读模式查看。</div>;
  const renderInlineText = (b: DocxBlock, readOnlyLinks = false): ReactNode => {
    if (!b.hyperlinks?.length) return b.text;
    return docxTextSegments(b).map((seg, i) => seg.link ? (
      <span
        key={`seg-${i}`}
        className="m3-docx-link"
        data-href={seg.link.target.kind === "external" ? seg.link.target.url : `#${seg.link.target.bookmark}`}
        title={seg.link.target.kind === "external" ? seg.link.target.url : `#${seg.link.target.bookmark}`}
        contentEditable={readOnlyLinks ? undefined : false}
        suppressContentEditableWarning
      >{seg.text}</span>
    ) : <span key={`seg-${i}`}>{seg.text}</span>);
  };
  const renderBlock = (b: DocxBlock) => docxBlockEditable(b) ? (
    <div key={b.paragraphIndex} className={`m3-docx-block m3-docx-${b.kind}${b.list ? " has-list" : ""}${state.selectedIndex === b.paragraphIndex ? " is-selected" : ""}`} data-paragraph-index={b.paragraphIndex} data-list-kind={b.list?.listKind ?? "none"} data-list-level={b.list?.level ?? 0} data-heading={b.headingLevel ?? undefined} style={b.list ? { paddingLeft: Math.max(0, b.list.level ?? 0) * 18 } : undefined} onMouseDown={() => setDocxSelectedIndex(b.paragraphIndex)}>
      {b.list ? <span className="m3-docx-list-marker" aria-hidden="true">{listMarkers.get(b.paragraphIndex) ?? "•"}</span> : null}
      <div
        className="m3-docx-editable"
        contentEditable={state.session?.editable ?? false}
        suppressContentEditableWarning
        spellCheck={false}
        onFocus={() => setDocxSelectedIndex(b.paragraphIndex)}
        onClick={(e) => {
          if (!(e.ctrlKey || e.metaKey)) return;
          const root = e.currentTarget;
          const cr = document.caretRangeFromPoint?.(e.clientX, e.clientY);
          if (!cr) return;
          const pre = document.createRange(); pre.selectNodeContents(root); pre.setEnd(cr.startContainer, cr.startOffset);
          const hl = hyperlinkAt(b, pre.toString().length);
          if (hl) { e.preventDefault(); void openDocxLink(hl.target); }
        }}
        onBlur={(e) => {
          const next = e.currentTarget.textContent ?? "";
          if (next !== b.text) void editBlock(b, next);
        }}
      >{renderInlineText(b)}</div>
    </div>
  ) : (
    <DocxReadOnlyLock key={b.paragraphIndex} onBlocked={() => toast("此区域包含复杂排版对象，为保护原件已设为只读，导出时将完整保留")}>
      <div className="m3-docx-block m3-docx-locked" data-reasons={b.readOnlyReasons.join(",")}>{renderInlineText(b, true)}</div>
    </DocxReadOnlyLock>
  );
  return (
    <div className="m3-docx-editor" data-block-count={state.blocks.length}>
      {ctxMenu ? (
        <div className="wb-more-menu m3-more-menu" role="menu" aria-label="段落上下文菜单" style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, zIndex: 320 }} onPointerDown={(e) => e.stopPropagation()}>
          {(["bullet", "numbered", "none"] as DocxListAction[]).map((a) => (
            <button key={a} type="button" role="menuitemradio" aria-checked={(state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind ?? "none") === a} onClick={() => { setCtxMenu(null); docxApplyList(a); }}>
              {a === "bullet" ? "项目符号" : a === "numbered" ? "编号" : "无"}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => { setCtxMenu(null); window.dispatchEvent(new CustomEvent("quire:docx-link-open")); }}>插入/编辑链接</button>
          <hr />
          <button type="button" role="menuitem" disabled={state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind !== "numbered"} onClick={() => { setCtxMenu(null); docxApplyList("restart"); }}>重新开始编号</button>
          <button type="button" role="menuitem" disabled={state.blocks.find((x) => x.paragraphIndex === state.selectedIndex)?.list?.listKind !== "numbered"} onClick={() => { setCtxMenu(null); docxApplyList("continue"); }}>继续编号</button>
        </div>
      ) : null}
      {linkDlg ? (
        <div className="wb-dialog-overlay" role="dialog" aria-label="链接">
          <div className="wb-dialog m3-link-dialog">
            <h3>插入/编辑链接</h3>
            <label>文本<input className="m3-link-text" value={linkDlg.text} onChange={(e) => setLinkDlg({ ...linkDlg, text: e.target.value })} /></label>
            <div className="m3-link-modes">
              <label><input type="radio" checked={linkDlg.mode === "external"} onChange={() => setLinkDlg({ ...linkDlg, mode: "external", error: "" })} /> 地址</label>
              <label><input type="radio" checked={linkDlg.mode === "anchor"} onChange={() => setLinkDlg({ ...linkDlg, mode: "anchor", error: "" })} /> 文档内位置</label>
            </div>
            {linkDlg.mode === "external" ? (
              <label>地址<input className="m3-link-url" placeholder="https://… 或 mailto:…" value={linkDlg.url} onChange={(e) => {
                const v = e.target.value; const check = v.trim() ? validateLinkAddress(v) : null;
                setLinkDlg({ ...linkDlg, url: v, error: check && !check.ok ? check.reason : "" });
              }} /></label>
            ) : (
              <label>文档内位置<select value={linkDlg.bookmark} onChange={(e) => setLinkDlg({ ...linkDlg, bookmark: e.target.value })}>
                <option value="">选择书签…</option>
                {bookmarks.map((bm) => <option key={bm.name} value={bm.name}>{bm.name}（段落 {bm.paragraphIndex}）</option>)}
              </select></label>
            )}
            {linkDlg.error ? <div className="m3-link-error" role="alert">{linkDlg.error}</div> : null}
            <div className="wb-dialog-buttons">
              <button type="button" onClick={() => {
                const b = state.blocks.find((x) => x.paragraphIndex === linkDlg.index); if (!b) { setLinkDlg(null); return; }
                const h = b.hyperlinks?.find((x) => linkDlg.start >= x.charStart && linkDlg.end <= x.charEnd);
                const patch = h ? buildRemoveLinkPatch(b, h.charStart, h.charEnd) : buildRemoveLinkPatch(b, linkDlg.start, linkDlg.end);
                setLinkDlg(null); void applyDocxLinkPatch(patch);
              }}>移除链接</button>
              <button type="button" onClick={() => setLinkDlg(null)}>取消</button>
              <button type="button" className="m3-btn-primary" onClick={() => {
                const b = state.blocks.find((x) => x.paragraphIndex === linkDlg.index); if (!b) { setLinkDlg(null); return; }
                let target;
                if (linkDlg.mode === "external") {
                  const check = validateLinkAddress(linkDlg.url);
                  if (!check.ok) { setLinkDlg({ ...linkDlg, error: check.reason }); return; }
                  target = { kind: "external" as const, url: check.url };
                } else {
                  if (!linkDlg.bookmark) { setLinkDlg({ ...linkDlg, error: "请选择文档内位置" }); return; }
                  target = { kind: "anchor" as const, bookmark: linkDlg.bookmark };
                }
                const original = linkTextForRange(b.text, linkDlg.start, linkDlg.end);
                const patch = buildSetLinkPatch(b, linkDlg.start, linkDlg.end, target, linkDlg.text !== original ? linkDlg.text : undefined);
                setLinkDlg(null); void applyDocxLinkPatch(patch);
              }}>应用</button>
            </div>
          </div>
        </div>
      ) : null}
      {!state.session.editable ? <div className="m3-docx-readonly-banner" role="status">当前文档以只读方式打开：{state.session.readOnlyReason ?? "受保护"}</div> : null}
      {grouped.map((item) => item.kind === "table" ? (
        <div
          key={`table-${item.table.tableIndex}-${item.table.blocks[0]?.paragraphIndex ?? 0}`}
          className="m3-docx-table-wrap"
          data-table-index={item.table.tableIndex}
        >
          <table className="m3-docx-table" role="table">
            <tbody>
              {item.table.rows.map((r) => (
                <tr key={r.row}>
                  {r.cells.map((cell, c) => (
                    <td
                      key={`${r.row}-${c}`}
                      className="m3-docx-table-cell"
                      data-paragraph-index={cell?.paragraphIndex}
                      data-row={r.row}
                      data-col={c}
                    >{cell ? renderInlineText(cell, true) : null}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : renderBlock(item.block))}
    </div>
  );
}






