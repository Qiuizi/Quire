import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
afterEach(() => cleanup());
import { applyTaskProgress, cancelPdfAnnotationExport, errorMessageForPdfExport, exportGate, getExportTask, progressPercent, setExportTask, resetExportTask } from "../stores/exportTaskStore";
import SelectionBarPopover from "../workbench/overlays/SelectionBarPopover";
import { clampRatio, fromWorkspaceLayout, narrowSplitTransition, nextFocusedPane, toWorkspaceLayout } from "../stores/splitWorkspaceStore";
import { applyLeaseChanged } from "../stores/editLeaseStore";
import { buildCompanionQuote, insertQuoteAtCursor, parseQuireOpenLink } from "../workbench/companion/companionQuote";
import { DOCX_EDIT_TOOLBAR_CONTROL_COUNT, DOCX_EDIT_TOOLBAR_CONTROLS } from "../workbench/toolbars/DocxEditToolbar";
import { DOCX_ALIGN_OPTIONS, DOCX_PARAGRAPH_STYLES } from "../workbench/toolbars/DocxEditToolbar";
import { DOCX_FORMAT_FIELD_LABELS } from "../workbench/DocxFormatInspector";
import { guardReadOnlyPatch } from "../stores/docxEditStore";
import { applyLocalCsvPatches, csvReadOnlyLabel } from "../stores/csvEditStore";
import { tokenizeCodeLine } from "../viewers/code/syntax";
import { tagColorOf, tagOverflow } from "../library/TagDotBadge";
import { buildM3Filter } from "../stores/libraryStore";
import { LIBRARY_TAG_COLORS, isLibraryTagColor, type LibraryTag } from "./contractM3";
import { dedupeOpenRequests, resetProcessedRequestIds } from "../workbench/desktop/openFilesRouter";
import { presenterStep } from "../viewers/office/PptxPresenterOverlay";
import { applyPrintResult, canExposeNativePdfExport, initialPrintFlow, PRINT_PREPARING_DELAY_MS, printNoticeForUnsavedDocx } from "../workbench/print/printController";
import type { DocxBlock } from "./contractM3";
import { CSV_EDIT_TOOLBAR_CONTROLS, CSV_EDIT_TOOLBAR_MAX_CONTROLS } from "../workbench/toolbars/CsvEditToolbar";
import { CODE_TOOLBAR_CONTROLS } from "../workbench/toolbars/CodeEditToolbar";
import { renderMarkdown } from "../viewers/markdown/markdown";
import { clearCompanionQuotes, consumeCompanionQuote, enqueueCompanionQuote, hasPendingCompanionQuote } from "../workbench/companion/companionQuoteBus";
import LibraryView from "../library/LibraryView";
import LibraryCardCover from "../library/LibraryCardCover";
import PptxPresenterOverlay from "../viewers/office/PptxPresenterOverlay";
import FileIcon, { fileBadgeLabel } from "../components/FileIcon";
import CodeEditToolbar, { codeToolbarPill } from "../workbench/toolbars/CodeEditToolbar";
import { codeToolbarKey, publishCodeToolbarState } from "../workbench/toolbars/codeToolbarState";
import { isCompanionNotePath } from "../lib/recent";
import type { AdapterRuntime } from "../viewers/adapter";

describe("M3-A PDF/EPUB annotation export", () => {
  it("gates encrypted or non-exportable PDFs", () => {
    const base = { encrypted: false, signed: false, permissionsAllowAnnots: true, exportAllowed: true, overwriteAllowed: false, quireAnnotationCount: 2, thirdPartyAnnotationCount: 0, exportableCount: 2, skipped: [], reason: null };
    expect(exportGate(base).allowed).toBe(true);
    expect(exportGate({ ...base, encrypted: true }).reason).toContain("加密 PDF");
    expect(exportGate({ ...base, exportAllowed: false, reason: "denied" })).toEqual({ allowed: false, reason: "denied" });
  });
  it("updates progress only for the matching requestId", () => {
    const s = { ...getExportTask() };
    const started = { ...s, phase: "exporting" as const, requestId: "req-1", progress: { phase: "", done: 0, total: 0 } };
    const next = applyTaskProgress(started, { requestId: "req-1", phase: "write", done: 3, total: 4 });
    expect(progressPercent(next)).toBe(75);
    expect(applyTaskProgress(started, { requestId: "other", phase: "write", done: 1, total: 2 })).toBe(started);
  });
  it("cancels active export and resets", async () => {
    setExportTask({ phase: "exporting", requestId: "req-cancel", progress: { phase: "", done: 0, total: 0 } });
    expect(await cancelPdfAnnotationExport()).toBe(true);
    expect(getExportTask().phase).toBe("cancelled");
    resetExportTask();
    expect(getExportTask().phase).toBe("idle");
  });
  it("maps export error codes to actionable Chinese copy", () => {
    expect(errorMessageForPdfExport("PDF_SIGNED")).toContain("数字签名");
    expect(errorMessageForPdfExport("PDF_ANNOTATION_VALIDATION_FAILED")).toContain("未生成目标文件");
  });
  it("renders single-row liquid-glass bar with strikeout, quote and ⋯ search", () => {
    let searched = false;
    render(<SelectionBarPopover mode="create" style={{}} barRef={null} onColor={() => undefined} onStrikeout={() => undefined} onNote={() => undefined} onCopy={() => undefined} onQuote={() => undefined} onSearch={() => { searched = true; }} />);
    expect(screen.getByLabelText("删除线")).toBeTruthy();
    expect(screen.getByLabelText("引用到右侧笔记")).toBeTruthy();
    expect(screen.queryByLabelText("在文档内搜索")).toBeNull();
    fireEvent.click(screen.getByLabelText("更多"));
    fireEvent.click(screen.getByText("搜索"));
    expect(searched).toBe(true);
  });
  it("echo bar supports deleting from ⋯ menu", () => {
    let deleted = false;
    render(<SelectionBarPopover mode="echo" currentColor="amber" currentKind="strikeout" style={{}} barRef={null} onColor={() => undefined} onStrikeout={() => undefined} onNote={() => undefined} onCopy={() => undefined} onQuote={() => undefined} onDelete={() => { deleted = true; }} />);
    fireEvent.click(screen.getByLabelText("更多"));
    fireEvent.click(screen.getByText("删除"));
    expect(deleted).toBe(true);
  });
});

describe("M3-B split / lease / companion", () => {
  it("clamps ratio and cycles two panes", () => {
    expect(clampRatio(0.05)).toBe(0.2);
    expect(clampRatio(0.95)).toBe(0.8);
    expect(clampRatio(Number.NaN)).toBe(0.5);
    expect(nextFocusedPane("primary")).toBe("secondary");
    expect(nextFocusedPane("secondary")).toBe("primary");
  });
  it("round-trips workspace layout ratio through clamp", () => {
    const s = fromWorkspaceLayout({ mode: "split", orientation: "horizontal", ratio: 0.9, primary: null, secondary: null });
    expect(s.ratio).toBe(0.8);
    expect(toWorkspaceLayout(s).mode).toBe("split");
  });
  it("collapses drawers below 1280 and restores them when leaving split", () => {
    const a = narrowSplitTransition({ mode: "single", narrowDrawersSnapshot: null }, "split", 1200, { leftOpen: true, rightOpen: true });
    expect(a.drawers).toEqual({ leftOpen: false, rightOpen: false });
    const b = narrowSplitTransition(a.state, "single", 1500, { leftOpen: false, rightOpen: false });
    expect(b.drawers).toEqual({ leftOpen: true, rightOpen: true });
    expect(b.state.narrowDrawersSnapshot).toBeNull();
  });
  it("forces read-only when another holder takes over the lease", () => {
    const entry = { holderId: "me", leaseId: "l1", granted: true, readOnlyBecauseTakenOver: false, currentHolderId: "me" };
    const r = applyLeaseChanged(entry, "me", { docKey: "d", holderId: "other", reason: "takenOver" });
    expect(r.forcedReadOnly).toBe(true);
    expect(r.entry?.granted).toBe(false);
    expect(applyLeaseChanged(entry, "me", { docKey: "d", holderId: "me", reason: "takenOver" }).forcedReadOnly).toBe(false);
  });
  it("builds quire://open quote backlink and parses it", () => {
    const block = buildCompanionQuote({ quote: "第一行\n第二行", docKey: "doc-1", docTitle: "书", page: 2 });
    expect(block).toContain("> 第一行");
    const href = /\((quire:\/\/open\?[^)]+)\)/.exec(block)?.[1] ?? "";
    expect(parseQuireOpenLink(href)).toMatchObject({ doc: "doc-1", page: 2, spineIndex: null });
    expect(parseQuireOpenLink("https://example.com")).toBeNull();
    const inserted = insertQuoteAtCursor("hello", 5, block);
    expect(inserted.content).toContain("hello\n\n> 第一行");
  });
});

describe("M3-C DOCX / CSV / code editors", () => {
  const block: DocxBlock = { paragraphIndex: 0, kind: "paragraph", headingLevel: null, styleId: null, text: "hi", textHash: "h", table: null, editable: true, readOnlyReasons: [], runs: [] };
  it("DOCX edit toolbar has 16 controls including list split after v0.4 H", () => {
    expect(DOCX_EDIT_TOOLBAR_CONTROL_COUNT).toBe(16);
    expect(DOCX_EDIT_TOOLBAR_CONTROLS).toHaveLength(16);
    expect(DOCX_EDIT_TOOLBAR_CONTROLS).toContain("列表"); expect(DOCX_EDIT_TOOLBAR_CONTROLS).toContain("链接");
    const labels = [...DOCX_EDIT_TOOLBAR_CONTROLS, ...DOCX_PARAGRAPH_STYLES.map((x) => x.label), ...DOCX_ALIGN_OPTIONS.map((x) => x.label), ...DOCX_FORMAT_FIELD_LABELS].join(" ");
    expect(labels).not.toMatch(/页边距|页面方向/);
    expect(DOCX_FORMAT_FIELD_LABELS).toHaveLength(9);
  });
  it("blocks patches to read-only complex nodes and allows normal blocks", () => {
    const patch = { type: "replaceText" as const, paragraphIndex: 0, baseTextHash: "h", text: "x" };
    expect(guardReadOnlyPatch([block], patch).ok).toBe(true);
    const locked = guardReadOnlyPatch([{ ...block, editable: false, readOnlyReasons: ["drawing"] }], patch);
    expect(locked).toEqual({ ok: false, reasons: ["drawing"] });
  });
  it("CSV patches preserve leading-zero strings and untouched cells", () => {
    const rows = [["00123", "独角兽笔记"], ["00456", "x"]];
    const next = applyLocalCsvPatches(rows, 0, [{ row: 0, col: 1, value: "y" }, { row: 1, col: 0, clear: true }], 2);
    expect(next[0][0]).toBe("00123");
    expect(next[0][1]).toBe("y");
    expect(next[1][0]).toBe("");
    expect(rows[0][1]).toBe("独角兽笔记");
  });
  it("locks large or attribute-readonly CSV sessions", () => {
    const s = { sessionId: "s", docKey: "k", fingerprint: "f", delimiter: ",", delimiterDetected: true, encoding: "UTF-8", bom: false, newline: "lf", rowCount: 2, columnCount: 2, hasHeader: false, editable: false, readOnlyReason: "largeFile", warnings: [] };
    expect(csvReadOnlyLabel(s)).toBe("只读锁定（大文件）");
    expect(csvReadOnlyLabel({ ...s, editable: true, readOnlyReason: null })).toBeNull();
  });
  it("tokenizes code keywords, strings and comments", () => {
    const tokens = tokenizeCodeLine('fn main() { let x = "hi"; } // ok');
    expect(tokens.some((t) => t.cls === "keyword" && t.text === "fn")).toBe(true);
    expect(tokens.some((t) => t.cls === "string" && t.text === '"hi"')).toBe(true);
    expect(tokens.some((t) => t.cls === "comment" && t.text.includes("// ok"))).toBe(true);
  });
});

describe("M3-D library / presenter / print / open files", () => {
  it("restricts tags to six low-saturation colors and max three dots", () => {
    expect(LIBRARY_TAG_COLORS).toEqual(["amber", "mist", "sage", "lotus", "slate", "mauve"]);
    expect(isLibraryTagColor("slate")).toBe(true);
    expect(isLibraryTagColor("rainbow")).toBe(false);
    expect(tagColorOf("nope")).toBe("slate");
    const tags: LibraryTag[] = LIBRARY_TAG_COLORS.map((c, i) => ({ id: i, name: c, color: c, sortOrder: i, docCount: 1 }));
    expect(tagOverflow(tags).visible).toHaveLength(3);
    expect(tagOverflow(tags).extra).toBe(3);
  });
  it("builds library filter with starred and multi-tag union", () => {
    expect(buildM3Filter({ starredOnly: true, selectedTagIds: [1, 2], tagMatch: "any", tagsExpanded: false }, "书")).toEqual({ starred: true, tagIds: [1, 2], tagMatch: "any", query: "书" });
  });
  it("dedupes open-file requests by requestId across cold start and second instance", () => {
    resetProcessedRequestIds();
    const req = (id: string) => ({ requestId: id, path: `C:/${id}.pdf`, source: "coldStart" as const, receivedAt: "2026-12-28T00:00:00Z" });
    expect(dedupeOpenRequests([req("a"), req("a"), req("b")]).map((x) => x.requestId)).toEqual(["a", "b"]);
    expect(dedupeOpenRequests([req("b"), req("c")]).map((x) => x.requestId)).toEqual(["c"]);
  });
  it("steps PPTX presenter slides and clamps boundaries", () => {
    expect(presenterStep(0, 5, "ArrowRight")).toBe(1);
    expect(presenterStep(4, 5, "Space")).toBe(4);
    expect(presenterStep(2, 5, "Home")).toBe(0);
    expect(presenterStep(2, 5, "End")).toBe(4);
    expect(presenterStep(1, 5, "Escape")).toBeNull();
  });
  it("runs print state flow with slow timer, cancel silence and retryable failure", () => {
    expect(PRINT_PREPARING_DELAY_MS).toBe(1000);
    expect(canExposeNativePdfExport({ webviewPrint: true, nativePdfExport: false, platform: "windows" })).toBe(false);
    const flow = initialPrintFlow();
    expect(applyPrintResult(flow, "cancelled").errorCode).toBeNull();
    expect(applyPrintResult(flow, "failed").errorCode).toBe("PRINT_FAILED");
    expect(printNoticeForUnsavedDocx(true)).toContain("不会写入原文件");
    expect(printNoticeForUnsavedDocx(false)).toBeNull();
  });
});

describe("M3-Wire toolbars, companion quote insertion & backlinks", () => {
  it("keeps CSV and code edit toolbars within Row 2 control budgets", () => {
    expect(CSV_EDIT_TOOLBAR_CONTROLS.length).toBeLessThanOrEqual(CSV_EDIT_TOOLBAR_MAX_CONTROLS);
    expect(CSV_EDIT_TOOLBAR_MAX_CONTROLS).toBeLessThanOrEqual(18);
    expect(CODE_TOOLBAR_CONTROLS.length).toBeLessThanOrEqual(10);
  });
  it("builds a quire://open backlink with source path and renders it as a real anchor", () => {
    const block = buildCompanionQuote({ quote: "摘录", docKey: "doc-key", docPath: "C:\\docs\\书.pdf", docTitle: "书", page: 3 });
    const href = /\((quire:\/\/open\?[^)]+)\)/.exec(block)?.[1] ?? "";
    expect(parseQuireOpenLink(href)).toMatchObject({ doc: "doc-key", path: "C:\\docs\\书.pdf", page: 3, spineIndex: null });
    const html = renderMarkdown(block).html;
    expect(html).toContain("md-link-quire");
    expect(html).not.toContain("md-link-local");
  });
  it("queues companion quotes until the note editor consumes them", () => {
    clearCompanionQuotes();
    expect(hasPendingCompanionQuote("note-1")).toBe(false);
    enqueueCompanionQuote("note-1", { quote: "A", docKey: "d" });
    expect(hasPendingCompanionQuote("note-1")).toBe(true);
    expect(consumeCompanionQuote("note-1")?.quote).toBe("A");
    expect(hasPendingCompanionQuote("note-1")).toBe(false);
  });
  it("mounts library sidebar and 3:4 EPUB/CSV/code covers in the real LibraryView tree", () => {
    const { container } = render(<LibraryView />);
    expect(container.querySelector(".m3-lib-sidebar")).not.toBeNull();
    expect(screen.getByRole("button", { name: /收藏/ })).toBeTruthy();
    cleanup();
    const epub = render(<LibraryCardCover preview={{ docKey: "e", kind: "epub", coverUrl: null, title: "书", authors: ["作者"], lines: [], rows: [], language: null }} title="书" kind="epub" />);
    expect(epub.container.querySelector(".m3-cover-epub .m3-epub-spine-shadow")).not.toBeNull();
    cleanup();
    const csv = render(<LibraryCardCover preview={null} title="表" kind="csv" />);
    expect(csv.container.querySelector(".m3-cover-csv")).not.toBeNull();
    cleanup();
    const code = render(<LibraryCardCover preview={{ docKey: "c", kind: "code", coverUrl: null, title: null, authors: [], lines: ["fn main() {}"], rows: [], language: "rust" }} title="main.rs" kind="code" />);
    expect(code.container.querySelector(".m3-cover-code .m3-cover-badge")?.textContent).toBe("rust");
  });
  it("mounts PptxPresenterOverlay with auto-hiding glass bar and laser toggle", () => {
    const { container } = render(<PptxPresenterOverlay slides={[{ index: 0, title: "一" }, { index: 1, title: "二" }]} onClose={() => undefined} />);
    expect(container.querySelector(".m3-presenter .m3-presenter-bar.glass")).not.toBeNull();
    fireEvent.click(screen.getByText(/L 激光/));
    expect(container.querySelector(".m3-laser-dot")).not.toBeNull();
  });
});

describe("M3-Fix blockers", () => {
  it("labels EPUB / CSV / code language badges instead of FILE", () => {
    expect(fileBadgeLabel("C:\\books\\山湖.epub")).toBe("EPUB");
    expect(fileBadgeLabel("C:\\data\\table.csv")).toBe("CSV");
    expect(fileBadgeLabel("C:\\src\\main.rs")).toBe("RS");
    expect(fileBadgeLabel("app.tsx")).toBe("TS");
    const { container } = render(<FileIcon kind="mixed.ts" size={14} />);
    expect(container.querySelector("text")?.textContent).toBe("TS");
  });
  it("syncs code Row 2 state even when published before the toolbar mounts", () => {
    const path = "C:\\qure-test\\sync-check.rs";
    const key = codeToolbarKey(path);
    publishCodeToolbarState(key, { languageName: "Rust", canEdit: true, editing: false, status: "只读预览", largeFile: false, dirty: false });
    const adapter = { handle: { path } } as unknown as AdapterRuntime;
    const { container } = render(<CodeEditToolbar adapter={adapter} />);
    expect(screen.getByRole("button", { name: "编辑" })).toBeTruthy();
    const pill = () => container.querySelector('[data-code-control="保存状态"]')?.textContent;
    expect(pill()).toBe("可编辑");
    expect(codeToolbarPill({ languageName: "Rust", canEdit: true, editing: true, status: "编辑中", largeFile: false, dirty: false })).toBe("编辑中");
    expect(codeToolbarPill({ languageName: "Rust", canEdit: true, editing: true, status: "未保存", largeFile: false, dirty: true })).toBe("未保存");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    act(() => publishCodeToolbarState(key, { languageName: "Rust", canEdit: true, editing: true, status: "未保存", largeFile: false, dirty: true }));
    expect(pill()).toBe("未保存");
    act(() => publishCodeToolbarState(key, { languageName: "Rust", canEdit: true, editing: false, status: "已保存", largeFile: false, dirty: false }));
    expect(pill()).toBe("已保存");
  });
  it("uses real library_preview cover, CSV cells and code lines", () => {
    const epub = render(<LibraryCardCover preview={{ docKey: "e", kind: "epub", coverUrl: "quire://epub/e/cover", title: "山海", authors: ["作者甲", "作者乙"], lines: [], rows: [], language: null }} title="山海" kind="epub" />);
    expect(epub.container.querySelector(".m3-epub-cover-img")?.getAttribute("src")).toBe("quire://epub/e/cover");
    expect(epub.container.querySelector(".m3-epub-cover-byline")?.textContent).toContain("作者甲");
    cleanup();
    const csv = render(<LibraryCardCover preview={{ docKey: "c", kind: "csv", coverUrl: null, title: "表", authors: [], lines: [], rows: [["姓名", "分数", "城市"], ["00123", "98", "成都"]], language: null }} title="表" kind="csv" />);
    expect(csv.container.textContent).toContain("00123");
    expect(csv.container.textContent).toContain("成都");
    cleanup();
    const code = render(<LibraryCardCover preview={{ docKey: "r", kind: "code", coverUrl: null, title: null, authors: [], lines: ["fn main() {", "    println!(\"hi\");"], rows: [], language: "rust" }} title="main.rs" kind="code" />);
    expect(code.container.textContent).toContain("println!");
    expect(code.container.querySelector(".m3-code-mini-line code")?.textContent).toBe("fn main() {");
  });
  it("identifies companion notes and includes kind filters in truth-library queries", () => {
    expect(isCompanionNotePath("C:\\notes\\mixed-笔记.md")).toBe(true);
    expect(isCompanionNotePath("C:\\notes\\普通.md")).toBe(false);
    expect(buildM3Filter({ starredOnly: false, selectedTagIds: [], tagMatch: "any", tagsExpanded: false }, "表", ["csv"]).kinds).toEqual(["csv"]);
  });
});



