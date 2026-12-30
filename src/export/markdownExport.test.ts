import { describe, expect, it } from "vitest";
import { assetsDirName, defaultMarkdownExportName, markdownExportErrorText, markdownSupportText, markdownWarningText } from "./markdownExport";
describe("N-prime markdown export helpers", () => {
  it("names output and asset dir from original stem", () => {
    expect(defaultMarkdownExportName("D:\\lib\\报告.docx")).toBe("报告-导出.md");
    expect(assetsDirName("D:\\lib\\报告.docx")).toBe("报告-导出_assets");
  });
  it("varies format support copy", () => {
    expect(markdownSupportText("docx")).toContain("页眉页脚不导出");
    expect(markdownSupportText("xlsx")).toContain("二级标题加表格");
    expect(markdownSupportText("csv")).toContain("表格");
    expect(markdownSupportText("pptx")).toContain("只导出文字");
    expect(markdownSupportText("pdf")).toContain("文本层");
    expect(markdownSupportText("code")).toContain("代码块");
  });
  it("maps warnings and errors", () => {
    expect(markdownWarningText("pdfBestEffort")).toBe("PDF 只导出了文本层");
    expect(markdownWarningText("noTextLayer")).toBe("这份 PDF 没有文本层，导出内容为空或很少");
    expect(markdownWarningText("mergedCellsFlattened")).toBe("合并单元格已展开为重复内容");
    expect(markdownWarningText("unsupportedImageFormat")).toBe("部分图片格式无法导出，已跳过");
    expect(markdownExportErrorText({ code: "RENDER_CANCELLED" })).toBe("已取消导出");
    expect(markdownExportErrorText({ code: "BUDGET_EXCEEDED" })).toBe("文件或图片过大，无法导出");
    expect(markdownExportErrorText({ code: "SNAPSHOT_GONE" })).toBe("文档已变化，请重新打开");
  });
});
