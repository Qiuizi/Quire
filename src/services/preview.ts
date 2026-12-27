import type { DocumentKind } from "./contract";

export interface PreviewDoc {
  id: number;
  path: string;
  name: string;
  kind: DocumentKind;
  size: number;
  file?: File;
  text?: string;
}

const byPath = new Map<string, PreviewDoc>();
const byId = new Map<number, PreviewDoc>();
let seq = 0;

export function previewKindFromName(name: string): DocumentKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown" || ext === "mdown" || ext === "mkd") return "markdown";
  if (ext === "txt" || ext === "text" || ext === "log") return "text";
  if (ext === "docx") return "docx";
  if (ext === "pptx") return "pptx";
  if (ext === "xlsx") return "xlsx";
  return "unknown";
}

export function registerPreviewFile(file: File): string {
  seq += 1;
  const id = -seq;
  const path = `preview://${id}/${file.name}`;
  const rec: PreviewDoc = {
    id,
    path,
    name: file.name,
    kind: previewKindFromName(file.name),
    size: file.size,
    file,
  };
  byPath.set(path, rec);
  byId.set(id, rec);
  return path;
}

export function registerPreviewText(name: string, text: string): string {
  const existing = [...byPath.values()].find((d) => d.name === name && d.text !== undefined);
  if (existing) return existing.path;
  seq += 1;
  const id = -seq;
  const path = `preview://sample/${name}`;
  const rec: PreviewDoc = {
    id,
    path,
    name,
    kind: previewKindFromName(name),
    size: new TextEncoder().encode(text).byteLength,
    text,
  };
  byPath.set(path, rec);
  byId.set(id, rec);
  return path;
}

export function getPreviewDocByPath(path: string): PreviewDoc | null {
  return byPath.get(path) ?? null;
}

export function getPreviewDocById(docId: number): PreviewDoc | null {
  return byId.get(docId) ?? null;
}

export async function previewBytes(rec: PreviewDoc): Promise<ArrayBuffer> {
  if (rec.text !== undefined) {
    const u8 = new TextEncoder().encode(rec.text);
    return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
  }
  if (rec.file) return rec.file.arrayBuffer();
  return new ArrayBuffer(0);
}

export async function previewDecode(rec: PreviewDoc): Promise<{ text: string; encoding: string; hadReplacementChars: boolean }> {
  const buf = await previewBytes(rec);
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "UTF-8", hadReplacementChars: false };
  } catch {
    /* try legacy Chinese encoding */
  }
  try {
    return {
      text: new TextDecoder("gb18030", { fatal: true }).decode(buf),
      encoding: "GB18030",
      hadReplacementChars: false,
    };
  } catch {
    const text = new TextDecoder("utf-8").decode(buf);
    return { text, encoding: "UTF-8", hadReplacementChars: text.includes("\uFFFD") };
  }
}