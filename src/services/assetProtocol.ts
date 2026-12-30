import { convertFileSrc } from "@tauri-apps/api/core";
import { getPreviewDocById, previewBytes } from "./preview";
import { readErrorBody } from "./ipc";
import { makeError } from "./errors";

/**
 * Resolve the platform-specific quire-asset origin while keeping route '/' separators literal.
 * convertFileSrc(fullRoute) applies encodeURIComponent to the whole string, turning '/' into '%2F';
 * WebView2/http::Uri::path() does not decode '%2F', which breaks route segment matching on Windows.
 * Passing an empty path to convertFileSrc yields:
 * - Windows: http://quire-asset.localhost/ (allowed by CSP connect-src / img-src)
 * - macOS/Linux: quire-asset://localhost/
 */
function quireAssetOriginBase(): string {
  const base = convertFileSrc("", "quire-asset");
  return base.endsWith("/") ? base : `${base}/`;
}

/** Only place that builds quire-asset URLs; accepts paths with or without a leading slash. */
export function quireAssetUrl(path: string): string {
  const normalized = path.replace(/^\/+/, "");
  const encodedPath = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${quireAssetOriginBase()}${encodedPath}`;
}

function assetUrl(path: string, query?: string): string {
  // Append the query outside URL construction so '?' '&' '=' stay query delimiters.
  const base = quireAssetUrl(path);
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
  return quireAssetUrl(`doc/${docId}/${rev}/raw`);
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
/**
 * B12 image protocol route (`/image/{docId}/{rev}/...`) through quire-asset.
 * Backend image routes may already be absolute quire-asset URLs (e.g. displayUrl/thumbUrl);
 * never prefix those a second time.
 */
export function imageAssetUrl(route: string): string {
  const trimmed = route.trim();
  if (!trimmed) return "";
  const nested = trimmed.match(/^(?:https?:\/\/[^/]+|quire-asset:\/\/[^/]+)\/(https?%3A.*)$/i);
  if (nested) {
    try { return decodeURIComponent(nested[1]); } catch { /* fall through */ }
  }
  if (/^(?:https?:|quire-asset:|asset:|blob:|data:)/i.test(trimmed)) return trimmed;
  // Defensive: recover a URL that was already prefixed once and percent-encoded as a path segment.
  if (/^https?%3A/i.test(trimmed)) {
    try { return decodeURIComponent(trimmed); } catch { /* fall through */ }
  }
  const [path, query] = trimmed.replace(/^\/+/, "").split("?", 2);
  const base = quireAssetUrl(path);
  return query ? `${base}?${query}` : base;
}

/** Resolve an image route/URL returned by the backend without double-prefixing absolute URLs. */
export function resolveImageSrc(route: string | null | undefined): string {
  if (!route) return "";
  return imageAssetUrl(route);
}
