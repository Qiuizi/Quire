import { convertFileSrc } from "@tauri-apps/api/core";
import { getPreviewDocById, previewBytes } from "./preview";
import { readErrorBody } from "./ipc";
import { makeError } from "./errors";

/** Only place that calls convertFileSrc for the quire-asset protocol. */
export function quireAssetUrl(path: string): string {
  return convertFileSrc(path, "quire-asset");
}

function assetUrl(path: string, query?: string): string {
  // Append the query outside convertFileSrc so '?' '&' '=' are never percent-encoded.
  const base = convertFileSrc(path, "quire-asset");
  return query ? `${base}?${query}` : base;
}

export interface PageBitmapParams {
  docId: number;
  rev: number;
  page: number;
  scale: number;
  rot: 0 | 90 | 180 | 270;
  gen: number;
  fmt: "rgba" | "png";
  /** 标签页 ID：后端按真实 tabId 隔离视口取消键，避免共享 __quire_asset__ 互相误杀。 */
  tab?: string;
}

function roundScale(s: number): number {
  return Math.round(s * 100) / 100;
}

function validScale(s: number): number {
  if (!Number.isFinite(s) || s <= 0) throw makeError("INVALID_ARGUMENT", "scale 必须为有限正数");
  return roundScale(s);
}

function rotParam(rot: number): number {
  return rot === 90 || rot === 180 || rot === 270 ? rot : 0;
}

export function pdfPageUrl(p: PageBitmapParams): string {
  const q = new URLSearchParams({
    scale: String(validScale(p.scale)),
    rot: String(rotParam(p.rot)),
    gen: String(p.gen),
    fmt: p.fmt,
    ...(p.tab ? { tab: p.tab } : {}),
  });
  return assetUrl(`pdf/${p.docId}/${p.rev}/page/${p.page}`, q.toString());
}

export function pdfTileUrl(p: PageBitmapParams & { col: number; row: number; tile: number }): string {
  const q = new URLSearchParams({
    scale: String(validScale(p.scale)),
    tile: String(p.tile),
    rot: String(rotParam(p.rot)),
    gen: String(p.gen),
    fmt: p.fmt,
    ...(p.tab ? { tab: p.tab } : {}),
  });
  return assetUrl(`pdf/${p.docId}/${p.rev}/page/${p.page}/tile/${p.col}/${p.row}`, q.toString());
}

export function rawDocUrl(docId: number, rev: number): string {
  return convertFileSrc(`doc/${docId}/${rev}/raw`, "quire-asset");
}

export interface RgbaBitmap {
  width: number;
  height: number;
  effectiveScale: number;
  generation: number;
  image: ImageBitmap;
}

async function fetchAssetResponse(url: string, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { signal });
  } catch (e) {
    if (signal?.aborted || (e as { name?: string } | null)?.name === "AbortError") {
      throw makeError("RENDER_CANCELLED", "位图请求已取消");
    }
    throw makeError("IO_ERROR", "quire-asset 协议连接失败（跨域未放行或协议未响应）");
  }
}

export async function fetchRgbaPage(url: string, signal?: AbortSignal): Promise<RgbaBitmap> {
  const res = await fetchAssetResponse(url, signal);
  if (!res.ok) throw await readErrorBody(res);
  const width = Number(res.headers.get("X-Quire-Width"));
  const height = Number(res.headers.get("X-Quire-Height"));
  const effectiveScale = Number(res.headers.get("X-Quire-Effective-Scale"));
  const generation = Number(res.headers.get("X-Quire-Generation"));
  const buf = await res.arrayBuffer();
  if (!width || !height || buf.byteLength !== width * height * 4) {
    throw makeError("PARSE_FAILED", "位图响应尺寸与数据长度不一致");
  }
  const data = new ImageData(new Uint8ClampedArray(buf), width, height);
  const image = await createImageBitmap(data);
  return { width, height, effectiveScale, generation, image };
}

export interface BitmapFetchResult {
  image: ImageBitmap;
  width: number;
  height: number;
  generation: number;
  effectiveScale: number;
}

/** PNG (default) or RGBA fetch via fetch so error bodies & generation header stay readable. */
export async function fetchPageBitmap(
  url: string,
  signal?: AbortSignal,
  fmt: "png" | "rgba" = "png",
): Promise<BitmapFetchResult> {
  if (fmt === "rgba") {
    const r = await fetchRgbaPage(url, signal);
    return {
      image: r.image,
      width: r.width,
      height: r.height,
      generation: r.generation,
      effectiveScale: r.effectiveScale,
    };
  }
  const res = await fetchAssetResponse(url, signal);
  if (!res.ok) throw await readErrorBody(res);
  const generation = Number(res.headers.get("X-Quire-Generation")) || 0;
  const effectiveScale = Number(res.headers.get("X-Quire-Effective-Scale")) || 0;
  const blob = await res.blob();
  const image = await createImageBitmap(blob);
  return {
    image,
    width: image.width,
    height: image.height,
    generation,
    effectiveScale,
  };
}

/** Original document bytes via rawUrl (Tauri asset protocol) or the browser-preview file. */
export async function fetchRawBytes(
  rawUrl: string,
  docId: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const rec = docId < 0 ? getPreviewDocById(docId) : null;
  if (rec) return previewBytes(rec);
  if (!rawUrl) throw makeError("INVALID_ARGUMENT", "rawUrl 为空");
  let res: Response;
  try {
    res = await fetch(rawUrl, { signal });
  } catch (e) {
    if (signal?.aborted || (e as { name?: string } | null)?.name === "AbortError") throw e;
    throw makeError("IO_ERROR", "原始文件读取失败（quire-asset 协议连接或跨域被拦截）");
  }
  if (!res.ok) throw await readErrorBody(res);
  return res.arrayBuffer();
}