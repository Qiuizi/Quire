import type { LibraryPreview } from "../services/contractM3";

/** 本地图片项（尚未登记 docKey）用后端生成的 PNG 字节造出真实缩略图预览。 */
export function localImagePreview(docKey: string | undefined, coverUrl: string): LibraryPreview {
  return {
    docKey: docKey ?? "",
    kind: "image",
    coverUrl,
    title: null,
    authors: [],
    lines: [],
    rows: [],
    language: null,
  };
}

export function localImageBlobUrl(bytes: number[]): string {
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
}
