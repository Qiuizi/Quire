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

  run<T>(priority: number, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const entry = {
        priority,
        run: () => {
          this.running += 1;
          task()
            .then(resolve, reject)
            .finally(() => {
              this.running -= 1;
              this.pump();
            });
        },
      };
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