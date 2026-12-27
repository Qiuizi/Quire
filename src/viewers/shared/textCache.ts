import type { PageTextLayer } from "../../services/contract";

/** Small LRU cache for PDF page text layers (max 40 pages per tab). */
export class TextLayerCache {
  private map = new Map<number, PageTextLayer>();

  constructor(private readonly max = 40) {}

  get(page: number): PageTextLayer | null {
    const v = this.map.get(page);
    if (!v) return null;
    this.map.delete(page);
    this.map.set(page, v);
    return v;
  }

  set(page: number, layer: PageTextLayer): void {
    if (this.map.has(page)) this.map.delete(page);
    this.map.set(page, layer);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

/** Minimal FIFO scheduler with a concurrency cap and priority (visible before prefetch). */
export class PriorityQueue {
  private running = 0;
  private fifo: Array<{ run: () => void; priority: number }> = [];

  constructor(private readonly limit: number) {}

  /** 排队阶段支持 signal 立即中止：已取消任务不再占用并发槽或发起网络请求。 */
  run<T>(priority: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.fifo.indexOf(entry);
        if (idx >= 0) this.fifo.splice(idx, 1);
        reject(new DOMException("aborted", "AbortError"));
        this.pump();
      };
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const entry = {
        priority,
        run: () => {
          if (settled) return;
          if (signal?.aborted) {
            onAbort();
            return;
          }
          settled = true;
          cleanup();
          this.running += 1;
          task()
            .then(resolve, reject)
            .finally(() => {
              this.running -= 1;
              this.pump();
            });
        },
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.fifo.push(entry);
      this.fifo.sort((a, b) => a.priority - b.priority);
      this.pump();
    });
  }

  private pump(): void {
    while (this.running < this.limit && this.fifo.length > 0) {
      const next = this.fifo.shift();
      next?.run();
    }
  }
}