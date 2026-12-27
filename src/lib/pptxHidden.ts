// 从 PPTX ZIP 读取隐藏幻灯片索引（0 基，按 presentation.xml 的放映顺序）。
// 纯浏览器离线实现：解析 ZIP 中央目录 + DecompressionStream('deflate-raw') + DOMParser。
// 只读取三个小型 XML 部件，不解压媒体，不修改任何文件。

function u16(d: DataView, o: number): number {
  return d.getUint16(o, true);
}
function u32(d: DataView, o: number): number {
  return d.getUint32(o, true);
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function listZip(bytes: Uint8Array): Map<string, ZipEntry> {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (u32(d, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return new Map();
  const count = u16(d, eocd + 10);
  let off = u32(d, eocd + 16);
  const out = new Map<string, ZipEntry>();
  const dec = new TextDecoder("utf-8");
  for (let n = 0; n < count && off + 46 <= bytes.length; n++) {
    if (u32(d, off) !== 0x02014b50) break;
    const method = u16(d, off + 10);
    const compressedSize = u32(d, off + 20);
    const nameLen = u16(d, off + 28);
    const extraLen = u16(d, off + 30);
    const commentLen = u16(d, off + 32);
    const localOffset = u32(d, off + 42);
    const name = dec.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    out.set(name, { name, method, compressedSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function readZipText(bytes: Uint8Array, entry: ZipEntry | undefined): Promise<string | null> {
  if (!entry) return null;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lo = entry.localOffset;
  if (lo + 30 > bytes.length || u32(d, lo) !== 0x04034b50) return null;
  const nameLen = u16(d, lo + 26);
  const extraLen = u16(d, lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const raw = bytes.subarray(start, start + entry.compressedSize);
  try {
    if (entry.method === 0) return new TextDecoder("utf-8").decode(raw);
    if (entry.method === 8) {
      if (typeof DecompressionStream === "undefined") return null;
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
      const stream = new Blob([ab]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder("utf-8").decode(new Uint8Array(buf));
    }
  } catch {
    return null;
  }
  return null;
}

function resolveTarget(target: string): string {
  let t = target.replace(/\\/g, "/");
  if (t.startsWith("/")) return t.slice(1);
  const parts = ["ppt", ...t.split("/")];
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

/** 返回隐藏幻灯片索引（0 基，按 sldIdLst 顺序）；解析失败返回空数组（按无隐藏处理）。 */
export async function hiddenSlidesFromPptx(bytes: Uint8Array): Promise<number[]> {
  try {
    const entries = listZip(bytes);
    const presXml = await readZipText(bytes, entries.get("ppt/presentation.xml"));
    const relsXml = await readZipText(bytes, entries.get("ppt/_rels/presentation.xml.rels"));
    if (!presXml || !relsXml) return [];
    const dom = new DOMParser();
    const pres = dom.parseFromString(presXml, "application/xml");
    const rels = dom.parseFromString(relsXml, "application/xml");
    const relMap = new Map<string, string>();
    for (const rel of Array.from(rels.getElementsByTagName("Relationship"))) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      if (id && target) relMap.set(id, resolveTarget(target));
    }
    const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const presNs = "http://schemas.openxmlformats.org/presentationml/2006/main";
    // sldId 属于 presentationml 命名空间（不是 relationships）；r:id 属性才在 relNs。
    let ids = Array.from(pres.getElementsByTagNameNS(presNs, "sldId"));
    if (ids.length === 0) ids = Array.from(pres.getElementsByTagName("sldId"));
    const hidden: number[] = [];
    for (let i = 0; i < ids.length; i++) {
      const rid = ids[i].getAttributeNS(relNs, "id") || ids[i].getAttribute("r:id");
      const target = rid ? relMap.get(rid) : undefined;
      if (!target) continue;
      const slideXml = await readZipText(bytes, entries.get(target));
      if (!slideXml) continue;
      const m = slideXml.match(/<p:sld\b[^>]*>/);
      if (m && /\bshow\s*=\s*["'](?:0|false)["']/.test(m[0])) hidden.push(i);
    }
    return hidden;
  } catch {
    return [];
  }
}