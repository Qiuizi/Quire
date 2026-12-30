import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconSidebar } from "../../components/icons";
import { toggleInspectorTab, toggleLeft, useLayout } from "../../stores/layoutStore";
import type { AdapterRuntime } from "../../viewers/adapter";
import { getCsvEdit, setCsvEdit, useCsvEdit, csvReadOnlyLabel } from "../../stores/csvEditStore";
import { ipcM3 } from "../../services/ipcM3";
import { isTauri, pickSavePath } from "../../services/system";
import { showDialog, toast } from "../../stores/notificationStore";
import { savedToast } from "../../lib/savePaneToast";

/** D3 CSV Row 2 edit toolbar: ≤ 12 controls, no row/column insertion or deletion. */
export const CSV_EDIT_TOOLBAR_MAX_CONTROLS = 12;
export const CSV_EDIT_TOOLBAR_CONTROLS = [
  "侧栏开关", "文件名", "分隔符", "编码", "单元格值输入", "保存状态", "另存为", "覆盖原文件", "检查器", "更多",
] as const;

/** Tell the mounted CsvViewer to reopen with new delimiter/encoding or reload after a save. */
export function csvCommand(cmd: string, detail: Record<string, unknown> = {}): void {
  window.dispatchEvent(new CustomEvent("quire:csv-command", { detail: { cmd, ...detail } }));
}

function csvSaveAs(adapter: AdapterRuntime): void {
  const cur = getCsvEdit();
  if (!cur.session) return;
  if (!cur.session.editable) { toast("当前 CSV 为只读锁定，无法保存修改"); return; }
  if (!isTauri) { toast("浏览器预览不写入 CSV 文件"); return; }
  void (async () => {
    const base = adapter.handle.path.split(/[\\/]/).pop() ?? "table.csv";
    const dot = base.lastIndexOf(".");
    const def = (dot > 0 ? base.slice(0, dot) : base) + "-已编辑" + (dot > 0 ? base.slice(dot) : ".csv");
    const target = await pickSavePath(def, [{ name: "CSV 表格", extensions: ["csv", "tsv"] }]);
    if (!target) return;
    setCsvEdit({ saveState: "saving" });
    try {
      const res = await ipcM3.csvSaveAs(cur.session!.sessionId, target, false);
      setCsvEdit({ session: { ...cur.session!, fingerprint: res.fingerprint }, patches: [], dirty: false, saveState: "saved" });
      csvCommand("reload");
      toast(savedToast(adapter.handle.tabId, target.split(/[\\/]/).pop() ?? target));
    } catch (e) {
      const code = (e as { code?: string })?.code;
      toast(code === "TARGET_EXISTS" ? "目标文件已存在，请换一个文件名" : "保存失败，原文件未改动");
      setCsvEdit({ saveState: "failed" });
    }
  })();
}

function csvOverwrite(adapter: AdapterRuntime): void {
  const cur = getCsvEdit();
  if (!cur.session) return;
  if (!cur.session.editable) { toast("当前 CSV 为只读锁定，请另存为"); return; }
  void adapter;
  showDialog({
    title: "覆盖原 CSV 文件？",
    description: "将先保留备份再写回原文件；取消则不会改动磁盘。",
    buttons: [
      { label: "取消" },
      {
        label: "确认覆盖原文件",
        onClick: () => {
          void (async () => {
            const now = getCsvEdit();
            if (!now.session) return;
            setCsvEdit({ saveState: "saving" });
            try {
              const res = await ipcM3.csvOverwrite(now.session.sessionId, now.session.fingerprint);
              setCsvEdit({ session: { ...now.session, fingerprint: res.fingerprint }, patches: [], dirty: false, saveState: "saved" });
              csvCommand("reload");
              toast("已覆盖保存原 CSV");
            } catch {
              toast("覆盖保存失败，原文件未改动");
              setCsvEdit({ saveState: "failed" });
            }
          })();
        },
      },
    ],
  });
}

export default function CsvEditToolbar({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const layout = useLayout();
  const state = useCsvEdit();
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  void tabId;
  const session = state.session;
  const locked = csvReadOnlyLabel(session);
  const delimiter = session?.delimiter ?? ",";
  const encoding = session?.encoding ?? "UTF-8";
  const fileName = adapter.handle.path.split(/[\\/]/).pop() ?? "table.csv";

  useEffect(() => {
    const onSave = (ev: Event) => {
      const tid = (ev as CustomEvent<{ tabId?: string }>).detail?.tabId;
      if (tid && tid !== adapter.handle.tabId) return;
      csvSaveAs(adapter);
    };
    window.addEventListener("quire:csv-save-as", onSave);
    return () => window.removeEventListener("quire:csv-save-as", onSave);
  }, [adapter]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (menuRef.current?.contains(t) || moreRef.current?.contains(t))) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey); };
  }, [menuOpen]);

  const rect = menuOpen ? moreRef.current?.getBoundingClientRect() : null;
  const pill = locked ? locked : state.saveState === "saving" ? "保存中" : state.saveState === "failed" ? "保存失败" : state.saveState === "saved" ? "已保存" : state.dirty ? "未保存" : "已就绪";
  const editing = state.editing;

  return (
    <div className="m3-csv-toolbar" data-control-count={CSV_EDIT_TOOLBAR_CONTROLS.length} data-max-controls={CSV_EDIT_TOOLBAR_MAX_CONTROLS}>
      <button type="button" className="wb-tb-btn" data-csv-control="侧栏开关" title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></button>
      <span className="wb-tb-title" data-csv-control="文件名" title={adapter.handle.path}>{fileName}</span>
      <select
        aria-label="分隔符"
        data-csv-control="分隔符"
        value={state.patches.length === 0 ? delimiter : state.patches.length ? delimiter : delimiter}
        disabled={!session?.editable}
        onChange={(e) => { csvCommand("reopen", { delimiter: e.target.value }); }}
      >
        <option value=",">逗号</option><option value=";">分号</option><option value={"\t"}>Tab</option><option value="|">竖线</option>
      </select>
      <select
        aria-label="编码"
        data-csv-control="编码"
        value={state.patches.length === 0 ? encoding : encoding}
        disabled={!session?.editable}
        onChange={(e) => { csvCommand("reopen", { encoding: e.target.value }); }}
      >
        <option>UTF-8</option><option>UTF-16LE</option><option>UTF-16BE</option><option>GB18030</option>
      </select>
      <input
        className="m3-csv-cell-toolinput"
        data-csv-control="单元格值输入"
        aria-label="单元格值"
        placeholder={editing ? "单元格值" : "双击单元格后在此编辑"}
        disabled={!editing}
        value={editing?.value ?? ""}
        onChange={(e) => {
          const cur = getCsvEdit().editing;
          if (cur) setCsvEdit({ editing: { ...cur, value: e.target.value } });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setCsvEdit({ editing: null });
          if (e.key === "Enter") csvCommand("commit-cell");
        }}
      />
      <span className="m3-save-pill" data-csv-control="保存状态" data-state={locked ? "failed" : state.saveState === "saved" ? "saved" : state.dirty ? "idle" : "idle"}>{pill}</span>
      <button type="button" className="m3-btn-primary" data-csv-control="另存为" disabled={!session?.editable} title="默认另存为新 CSV（Ctrl+S）" onClick={() => csvSaveAs(adapter)}>另存为</button>
      <button type="button" className="wb-tb-btn" data-csv-control="覆盖原文件" disabled={!session?.editable} title="覆盖前会再次确认" onClick={() => csvOverwrite(adapter)}>覆盖原文件</button>
      <button type="button" className="wb-tb-btn" data-csv-control="检查器" title="批注与摘录" onClick={() => toggleInspectorTab("annotations")}>Aa</button>
      <button ref={moreRef} type="button" className="wb-tb-btn" data-csv-control="更多" title="更多" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>⋯</button>
      {menuOpen && rect
        ? createPortal(
            <div ref={menuRef} className="wb-more-menu m3-more-menu" role="menu" aria-label="CSV 更多操作" style={{ position: "fixed", top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right), zIndex: 300 }}>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); csvSaveAs(adapter); }}>另存为新 CSV…</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); csvOverwrite(adapter); }}>覆盖原文件…</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); window.dispatchEvent(new CustomEvent("quire:print-request")); }}>打印预览…</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); window.dispatchEvent(new CustomEvent("quire:open-markdown-export", { detail: { tabId: adapter.handle.tabId ?? undefined } })); }}>导出为 Markdown…</button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

