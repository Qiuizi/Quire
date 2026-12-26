//! PDF 页面渲染服务（Q09）：并发上限、FIFO 队列、LRU 位图缓存、代数（generation）失效。
//!
//! - 同一时刻最多 2 个 Rust 渲染任务在跑，其余排队；
//! - 渲染结果以 Blob URL 缓存在内存里，按「可见页固定 + 最久未用淘汰」限制条数与像素字节数；
//! - 每次缩放 / 重新加载调用 `invalidate(docId)`：排队中的旧任务直接取消，
//!   正在跑的旧任务跑完也会丢弃结果（不会写进缓存，也不会覆盖新画面）；
//! - 关闭标签页调用 `dropDoc(docId)`：撤销该文档的全部 Blob URL 并释放缓存。

import { api, type DocHandle, type PageSize } from "../platform";

const MAX_CONCURRENT = 2;
export const MAX_CACHE_BYTES = 96 * 1024 * 1024;
export const MAX_CACHE_ENTRIES = 24;
const MAX_RENDER_DIM = 4096;

export interface PageImage {
  url: string;
  key: string;
  /** 是否命中缓存（没有新开 Rust 渲染）。 */
  cached: boolean;
}

export class RenderError extends Error {
  code: "obsolete" | "browser" | "failed";
  constructor(code: "obsolete" | "browser" | "failed", message: string) {
    super(message);
    this.name = "RenderError";
    this.code = code;
  }
}

interface CacheEntry {
  key: string;
  docKey: number;
  page: number;
  url: string;
  bytes: number;
}

interface Job {
  key: string;
  docKey: number;
  doc: DocHandle;
  page: number;
  renderScale: number;
  gen: number;
  state: "queued" | "running";
  promise: Promise<PageImage>;
  resolve: (v: PageImage) => void;
  reject: (e: unknown) => void;
}

const DEFAULT_SIZE: PageSize = { width: 612, height: 792 };

function roundScale(s: number): number {
  return Math.round(s * 1000) / 1000;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

class PdfRenderService {
  private cache = new Map<string, CacheEntry>(); // 插入顺序 = LRU 顺序（旧 → 新）
  private cacheBytes = 0;
  private jobs = new Map<string, Job>();
  private queue: Job[] = [];
  private running = 0;
  private gens = new Map<number, number>();
  private visible = new Map<string, string>(); // "docId:page" -> 当前可见对应的缓存 key
  private evictListeners = new Map<string, Set<() => void>>();
  /** 便于验收脚本读取的统计口径。 */
  renderCount = 0;
  droppedStaleJobs = 0;

  private genOf(docId: number): number {
    return this.gens.get(docId) ?? 0;
  }

  private sizeOf(doc: DocHandle, page: number): PageSize {
    return doc.pageSizes?.[page] ?? doc.pageSizes?.[0] ?? DEFAULT_SIZE;
  }

  private renderScaleFor(doc: DocHandle, page: number, cssScale: number): number {
    const ps = this.sizeOf(doc, page);
    const dpr = typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const maxDim = Math.max(ps.width, ps.height, 1);
    const cap = MAX_RENDER_DIM / maxDim;
    return roundScale(clamp(cssScale * dpr, 0.1, Math.min(8, cap)));
  }

  keyFor(docId: number, page: number, cssScale: number, doc?: DocHandle): string {
    const rs = doc
      ? this.renderScaleFor(doc, page, cssScale)
      : roundScale(clamp(cssScale, 0.1, 8));
    return `${docId}:${page}:${rs}`;
  }

  /** 缩放 / 重载：作废该文档旧的渲染任务与代数。旧的正在跑的任务结果会被丢弃。 */
  invalidate(docId: number): number {
    const next = this.genOf(docId) + 1;
    this.gens.set(docId, next);
    // 取消仍在排队的旧任务（还没开始跑，没必要再跑）
    const kept: Job[] = [];
    for (const job of this.queue) {
      if (job.docKey === docId) {
        this.droppedStaleJobs += 1;
        job.reject(new RenderError("obsolete", "渲染任务已过期"));
      } else {
        kept.push(job);
      }
    }
    this.queue = kept;
    // 旧代数的排队 key 从 jobs 中移除（正在跑的保留在 jobs 里直到结束，由 token 判断丢弃）
    for (const [key, job] of this.jobs) {
      if (job.docKey === docId && job.state === "queued") this.jobs.delete(key);
    }
    return next;
  }

  /** 关闭标签页：作废任务并释放该文档的全部缓存。 */
  dropDoc(docId: number): void {
    this.invalidate(docId);
    for (const [key, entry] of Array.from(this.cache)) {
      if (entry.docKey === docId) this.removeEntry(key, true);
    }
    for (const k of Array.from(this.visible.keys())) {
      if (k.startsWith(`${docId}:`)) this.visible.delete(k);
    }
  }

  /** 标记某页当前是否可见；可见页的缓存条目不会被 LRU 淘汰。 */
  setVisible(doc: DocHandle, page: number, cssScale: number, isVisible: boolean): string {
    const vk = `${doc.docId}:${page}`;
    const key = this.keyFor(doc.docId, page, cssScale, doc);
    if (isVisible) this.visible.set(vk, key);
    else if (this.visible.get(vk) === key) this.visible.delete(vk);
    return key;
  }

  private isPinned(key: string): boolean {
    for (const k of this.visible.values()) if (k === key) return true;
    return false;
  }

  onEvict(key: string, cb: () => void): () => void {
    let set = this.evictListeners.get(key);
    if (!set) {
      set = new Set();
      this.evictListeners.set(key, set);
    }
    set.add(cb);
    return () => {
      const s = this.evictListeners.get(key);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.evictListeners.delete(key);
    };
  }

  private removeEntry(key: string, notify: boolean): void {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cache.delete(key);
    this.cacheBytes -= entry.bytes;
    URL.revokeObjectURL(entry.url);
    if (notify) {
      const set = this.evictListeners.get(key);
      if (set) {
        for (const cb of Array.from(set)) cb();
        this.evictListeners.delete(key);
      }
    }
  }

  private evictIfNeeded(): void {
    while (this.cache.size > MAX_CACHE_ENTRIES || this.cacheBytes > MAX_CACHE_BYTES) {
      let victim: string | null = null;
      for (const key of this.cache.keys()) {
        if (!this.isPinned(key)) {
          victim = key;
          break;
        }
      }
      if (!victim) break; // 全是当前可见页：允许暂时超额
      this.removeEntry(victim, true);
    }
  }

  requestPage(doc: DocHandle, page: number, cssScale: number): Promise<PageImage> {
    const docKey = doc.docId;
    const renderScale = this.renderScaleFor(doc, page, cssScale);
    const key = `${docKey}:${page}:${renderScale}`;

    const hit = this.cache.get(key);
    if (hit) {
      // LRU：命中后移到队尾
      this.cache.delete(key);
      this.cache.set(key, hit);
      return Promise.resolve({ url: hit.url, key, cached: true });
    }

    const existing = this.jobs.get(key);
    if (existing) return existing.promise;

    let resolve!: (v: PageImage) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<PageImage>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const job: Job = {
      key,
      docKey,
      doc,
      page,
      renderScale,
      gen: this.genOf(docKey),
      state: "queued",
      promise,
      resolve,
      reject,
    };
    this.jobs.set(key, job);
    this.queue.push(job);
    this.pump();
    return promise;
  }

  private pump(): void {
    while (this.running < MAX_CONCURRENT && this.queue.length > 0) {
      const job = this.queue.shift()!;
      // 排队期间被作废 / 已不在 jobs 里：直接跳过
      if (this.jobs.get(job.key) !== job) {
        this.droppedStaleJobs += 1;
        job.reject(new RenderError("obsolete", "渲染任务已过期"));
        continue;
      }
      job.state = "running";
      this.running += 1;
      this.run(job).finally(() => {
        this.running -= 1;
        if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
        this.pump();
      });
    }
  }

  private async run(job: Job): Promise<void> {
    try {
      this.renderCount += 1;
      const buf = await api.renderPdfPage(job.doc, job.page, job.renderScale);
      const alive = this.genOf(job.docKey) === job.gen;
      if (buf === null) {
        job.reject(new RenderError("browser", "浏览器预览模式不支持渲染 PDF，请在 Windows 桌面版里打开这份文件。"));
        return;
      }
      if (!alive) {
        // 过期任务：丢弃结果，不写缓存、不通知界面
        this.droppedStaleJobs += 1;
        job.reject(new RenderError("obsolete", "渲染任务已过期"));
        return;
      }
      const url = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
      const ps = this.sizeOf(job.doc, job.page);
      const bytes = Math.round(ps.width * job.renderScale) * Math.round(ps.height * job.renderScale) * 4;
      // 如果在渲染期间同一个 key 又被请求过（理论上不会：invalidate 会换 gen），直接覆盖
      const prev = this.cache.get(job.key);
      if (prev) this.removeEntry(job.key, false);
      this.cache.set(job.key, { key: job.key, docKey: job.docKey, page: job.page, url, bytes });
      this.cacheBytes += bytes;
      this.evictIfNeeded();
      // 极端情况：刚插入就被淘汰（全部被 pin 住不会发生），仍把 URL 交给这一次请求者
      job.resolve({ url, key: job.key, cached: false });
    } catch (e) {
      if (this.genOf(job.docKey) !== job.gen) {
        this.droppedStaleJobs += 1;
        job.reject(new RenderError("obsolete", "渲染任务已过期"));
      } else {
        job.reject(e instanceof RenderError ? e : new RenderError("failed", e instanceof Error ? e.message : String(e)));
      }
    }
  }

  stats() {
    return {
      cacheEntries: this.cache.size,
      cacheBytes: this.cacheBytes,
      queued: this.queue.length,
      running: this.running,
      renderCount: this.renderCount,
      droppedStaleJobs: this.droppedStaleJobs,
      visible: Array.from(this.visible.values()),
    };
  }
}

export const pdfRender = new PdfRenderService();

// 便于桌面回归 / 性能实测脚本读取渲染队列与缓存状态。
if (typeof window !== "undefined") {
  (window as unknown as { __quirePdfStats?: () => unknown }).__quirePdfStats = () => pdfRender.stats();
}