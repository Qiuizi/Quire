import type { DocumentHandle } from "./adapter";
import type { AdapterRuntime } from "./adapter";
import { PdfAdapter } from "./pdf/PdfAdapter";
import { createMarkdownAdapter } from "./markdown/MarkdownAdapter";
import { createTextAdapter } from "./text/TextAdapter";
import { createDocxAdapter } from "./office/DocxAdapter";
import { createPptxAdapter } from "./office/PptxAdapter";
import { createXlsxAdapter } from "./office/XlsxAdapter";
import { EpubAdapter } from "./epub/EpubAdapter";
import { CsvAdapter } from "./csv/CsvAdapter";
import { CodeAdapter } from "./code/CodeAdapter";
import { HtmlAdapter } from "./html/HtmlAdapter";
import { ImageAdapter } from "./image/ImageAdapter";
import { UnsupportedAdapter } from "./unsupported/UnsupportedAdapter";

function UnsupportedView({ tabId }: { tabId: string }) {
  return (
    <div className="unsupported-view" data-tab={tabId}>
      <div className="unsupported-title">暂不支持这种文件格式</div>
      <p className="unsupported-desc">Quire 目前支持 PDF、DOCX、PPTX、XLSX、Markdown 与纯文本文件。</p>
    </div>
  );
}

/** Single mapping from opened handle to a concrete DocumentAdapter (pdf/markdown/text/office/unsupported). */
export function createAdapter(handle: DocumentHandle): AdapterRuntime {
  switch (handle.kind) {
    case "pdf":
      return new PdfAdapter(handle);
    case "markdown":
      return createMarkdownAdapter(handle);
    case "text":
      return createTextAdapter(handle);
    case "docx":
      return createDocxAdapter(handle);
    case "pptx":
      return createPptxAdapter(handle);
    case "xlsx":
      return createXlsxAdapter(handle);
    case "epub":
      return new EpubAdapter(handle);
    case "csv":
      return new CsvAdapter(handle);
    case "code":
      return new CodeAdapter(handle);
    case "html":
      return new HtmlAdapter(handle);
    case "image":
      return new ImageAdapter(handle);
    default:
      return new UnsupportedAdapter(handle, UnsupportedView);
  }
}

