//! Frontend bitmap LRU (default 192 MiB, width*height*4 estimate). ImageBitmap entries are closed on eviction.

export interface BitmapMeta {
  tabId: string;
  docId: number;
  rev: number;
  kind: "page" | "thumb";
}

export interface CachedBitmap {
  image: ImageBitmap;
  width: number;
  height: number;
  bytes: number;
  generation: number;
  meta: BitmapMeta;
  lastUsed: number;
}

const DEFAULT_BUDGET_MB = 192;
const BUDGET_KEY = "quire.bitmapBudgetMiB";

function readBudgetBytes(): number {
  try {
    const raw = localStorage.getItem(BUDGET_KEY);
    const mib = raw ? Number(raw) : NaN;
    if (Number.isFinite(mib) && mib >= 32 && mib <= 1024) return Math.round(mib * 1024 * 1024);
  } catch {
    /* ignore */
  }
  return DEFAULT_BUDGET_MB * 1024 * 1024;
}

class BitmapCache {
  private entries = new Map<string, CachedBitmap>();
  private totalBytes = 0;
  private budgetBytes = readBudgetBytes();
  private activeTabId: string | null = null;
  private tick = 0;

  setActiveTab(tabId: string | null): void {
    this.activeTabId = tabId;
  }

  setBudgetMiB(mib: number): void {
    if (!Number.isFinite(mib) || mib < 32) return;
    this.budgetBytes = Math.round(mib * 1024 * 1024);
    try {
      localStorage.setItem(BUDGET_KEY, String(Math.round(mib)));
    } catch {
      /* ignore */
    }
    this.evict(this.budgetBytes, null);
  }

  budgetMiB(): number {
    return Math.round(this.budgetBytes / (1024 * 1024));
  }

  get(key: string): CachedBitmap | null {
    const e = this.entries.get(key);
    if (!e) return null;
    e.lastUsed = ++this.tick;
    return e;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  peek(key: string): CachedBitmap | null {
    return this.entries.get(key) ?? null;
  }

  put(key: string, image: ImageBitmap, width: number, height: number, generation: number, meta: BitmapMeta): void {
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes -= prev.bytes;
      this.entries.delete(key);
      if (prev.image !== image) {
        try { prev.image.close(); } catch { /* ignore */ }
      }
    }
    const bytes = Math.max(0, width * height * 4);
    this.entries.set(key, { image, width, height, bytes, generation, meta, lastUsed: ++this.tick });
    this.totalBytes += bytes;
    this.evict(this.budgetBytes, key);
  }

  release(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.totalBytes -= e.bytes;
    this.closeEntry(e);
  }

  releaseTab(tabId: string): number {
    let n = 0;
    for (const [k, e] of [...this.entries]) {
      if (e.meta.tabId === tabId) {
        this.entries.delete(k);
        this.totalBytes -= e.bytes;
        this.closeEntry(e);
        n += 1;
      }
    }
    return n;
  }

  releaseDoc(docId: number, rev?: number): number {
    let n = 0;
    for (const [k, e] of [...this.entries]) {
      if (e.meta.docId === docId && (rev === undefined || e.meta.rev === rev)) {
        this.entries.delete(k);
        this.totalBytes -= e.bytes;
        this.closeEntry(e);
        n += 1;
      }
    }
    return n;
  }

  clear(): void {
    for (const e of this.entries.values()) this.closeEntry(e);
    this.entries.clear();
    this.totalBytes = 0;
  }

  stats(): { bytes: number; entries: number; budgetBytes: number; pages: number; thumbs: number } {
    let pages = 0;
    let thumbs = 0;
    for (const e of this.entries.values()) {
      if (e.meta.kind === "page") pages += 1;
      else thumbs += 1;
    }
    return { bytes: this.totalBytes, entries: this.entries.size, budgetBytes: this.budgetBytes, pages, thumbs };
  }

  private closeEntry(e: CachedBitmap): void {
    try { e.image.close(); } catch { /* ignore */ }
  }

  /** Eviction order: inactive tab thumbs -> inactive pages -> active thumbs -> active pages (oldest first). */
  private evict(limit: number, protectedKey: string | null): void {
    if (this.totalBytes <= limit) return;
    const rank = (e: CachedBitmap): number => {
      const active = this.activeTabId !== null && e.meta.tabId === this.activeTabId;
      if (!active) return e.meta.kind === "thumb" ? 0 : 1;
      return e.meta.kind === "thumb" ? 2 : 3;
    };
    const list = [...this.entries.entries()].sort((a, b) => {
      const d = rank(a[1]) - rank(b[1]);
      return d !== 0 ? d : a[1].lastUsed - b[1].lastUsed;
    });
    for (const [k, e] of list) {
      if (this.totalBytes <= limit) break;
      if (k === protectedKey) continue;
      this.entries.delete(k);
      this.totalBytes -= e.bytes;
      this.closeEntry(e);
    }
  }
}

export const bitmapCache = new BitmapCache();