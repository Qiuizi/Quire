import { describe, expect, it } from "vitest";
import { buildExportHtml, escapeHtml, markdownToSimpleHtml } from "./exportHtml";
import { docxBlocksToHtml } from "./docxExportHtml";
import { csvToSheet, sheetsToHtml } from "./sheetExportHtml";
import { pdfExportErrorMessage, isPptxExportUnsupported } from "../../workbench/overlays/PrintExportDialog";
import type { DocxBlock } from "../../services/contractM3";

describe("N print preview and export HTML", () => {
  it("escapes HTML and emits inline typography without @page dimensions", () => {
    expect(escapeHtml("<a&b\"")).toBe("&lt;a&amp;b&quot;");
    const html = markdownToSimpleHtml("# 标题\n\n正文 **粗体**\n\n- 项一\n- 项二\n\n```rs\nfn main(){}\n```");
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain("<ul><li>项一</li><li>项二</li></ul>");
    expect(html).toContain("<pre><code>");
    const doc = buildExportHtml({ title: "T", bodyHtml: html });
    expect(doc).not.toContain("@page");
    expect(doc).toContain("Source Serif 4");
    expect(doc).toContain("10.5pt");
    expect(doc).toContain("line-height:1.6");
    expect(doc).toContain("display:table-header-group");
    expect(doc).toContain("break-inside:avoid");
    expect(doc).toContain("break-after:avoid");
  });
  it("renders annotations only when enabled", () => {
    const ann = [{ id: "1", quote: "<q>", note: "注" }];
    expect(buildExportHtml({ title: "T", bodyHtml: "", annotations: ann, includeAnnotations: true })).toContain("pdf-annotation-list");
    expect(buildExportHtml({ title: "T", bodyHtml: "", annotations: ann, includeAnnotations: false })).not.toContain("pdf-annotation-list");
  });
  it("renders DOCX blocks, multi-sheet page breaks and CSV rows", () => {
    const blocks = [{ paragraphIndex: 0, kind: "heading", headingLevel: 1, styleId: null, text: "标题", textHash: "a", table: null, editable: true, readOnlyReasons: [], runs: [] }, { paragraphIndex: 1, kind: "paragraph", headingLevel: null, styleId: null, text: "正文", textHash: "b", table: null, editable: true, readOnlyReasons: [], runs: [] }] as DocxBlock[];
    expect(docxBlocksToHtml("T", blocks)).toContain("<h1>标题</h1>");
    const sheet = csvToSheet("S", "a,b\n1,2");
    expect(sheet.rows).toEqual([["a", "b"], ["1", "2"]]);
    const html = sheetsToHtml("T", [{ name: "一", rows: [["h"], ["v"]] }, { name: "二", rows: [["x"]] }]);
    expect(html).toContain("sheet-break");
    expect(html.match(/class="sheet-section sheet-break"/g)).toHaveLength(1);
  });
  it("renders DOCX tables, lists and hyperlinks and repeats frozen sheet header rows", () => {
    const base = { headingLevel: null, styleId: null, textHash: "h", editable: true, readOnlyReasons: [], runs: [] };
    const blocks = [
      { ...base, paragraphIndex: 0, kind: "paragraph", text: "链接", table: null, hyperlinks: [{ charStart: 0, charEnd: 2, target: { kind: "external", url: "https://example.com" } }] },
      { ...base, paragraphIndex: 1, kind: "paragraph", text: "第一条", table: null, list: { numId: "1", level: 0, listKind: "numbered" } },
      { ...base, paragraphIndex: 2, kind: "paragraph", text: "第二条", table: null, list: { numId: "1", level: 0, listKind: "numbered" } },
      { ...base, paragraphIndex: 3, kind: "tableCell", text: "单元A", table: { tableIndex: 0, row: 0, col: 0 } },
      { ...base, paragraphIndex: 4, kind: "tableCell", text: "单元B", table: { tableIndex: 0, row: 0, col: 1 } },
    ] as DocxBlock[];
    const html = docxBlocksToHtml("T", blocks);
    expect(html).toContain('<a href="https://example.com">链接</a>');
    expect(html).toContain("1. 第一条");
    expect(html).toContain("2. 第二条");
    expect(html).toContain("<table class=\"docx-table\"><tbody><tr><td>单元A</td><td>单元B</td></tr></tbody></table>");
    const sheetHtml = sheetsToHtml("T", [{ name: "S", headerRows: 2, rows: [["标题", "值"], ["冻结", "行"], ["a", "1"], ["b", "2"]] }]);
    const thead = sheetHtml.match(/<thead>(.*?)<\/thead>/)?.[1] ?? "";
    expect(thead).toContain("<th>标题</th>");
    expect(thead).toContain("<th>冻结</th>");
    expect(thead).not.toContain("<th>a</th>");
    expect(sheetHtml).toContain("<td>a</td>");
    const noHeader = sheetsToHtml("T", [{ name: "Calc", headerRows: 0, rows: [["197.5", "x"], ["2", "y"]] }]);
    expect(noHeader).not.toContain("<thead>");
    expect(noHeader).not.toContain("<th>");
    expect(noHeader).toContain("<td>197.5</td>");
  });
  it("maps export errors and marks PPTX unsupported", () => {
    expect(pdfExportErrorMessage({ code: "INVALID_ARGUMENT", details: { reason: "invalidPageRange" } })).toBe("页码范围无效或超出页数");
    expect(pdfExportErrorMessage({ code: "RENDER_CANCELLED" })).toBe("已取消导出");
    expect(pdfExportErrorMessage({ code: "RENDER_TIMEOUT" })).toBe("导出超时，请缩小范围后重试");
    expect(pdfExportErrorMessage({ code: "UNSUPPORTED_FORMAT", details: { reason: "encrypted" } })).toBe("加密 PDF 暂不支持导出");
    expect(isPptxExportUnsupported("pptx")).toBe(true);
    expect(isPptxExportUnsupported("pdf")).toBe(false);
  });
});


