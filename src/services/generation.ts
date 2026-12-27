import { ipc } from "./ipc";

interface TabGeneration {
  generation: number;
  docId: number;
  timer: number | null;
}

const COALESCE_MS = 80;

/** Per-tab render generation with 80ms coalesced cancel_render_generation. */
class GenerationManager {
  private tabs = new Map<string, TabGeneration>();

  current(tabId: string): number {
    return this.tabs.get(tabId)?.generation ?? 0;
  }

  /** Increment local generation immediately; backend cancel is coalesced/immediate. */
  bump(tabId: string, docId: number, immediate = false): number {
    let st = this.tabs.get(tabId);
    if (!st || st.docId !== docId) {
      if (st?.timer != null) window.clearTimeout(st.timer);
      st = { generation: st && st.docId === docId ? st.generation : 0, docId, timer: null };
      this.tabs.set(tabId, st);
    }
    st.generation += 1;
    const gen = st.generation;
    if (immediate) {
      this.flush(tabId);
    } else if (st.timer == null) {
      st.timer = window.setTimeout(() => {
        const cur = this.tabs.get(tabId);
        if (cur) cur.timer = null;
        this.flush(tabId);
      }, COALESCE_MS);
    }
    return gen;
  }

  flush(tabId: string): void {
    const st = this.tabs.get(tabId);
    if (!st) return;
    if (st.timer != null) {
      window.clearTimeout(st.timer);
      st.timer = null;
    }
    void ipc.cancelRenderGeneration(tabId, st.docId, st.generation).catch(() => {
      /* cancelled generation errors are silent */
    });
  }

  dispose(tabId: string): void {
    const st = this.tabs.get(tabId);
    if (!st) return;
    if (st.timer != null) window.clearTimeout(st.timer);
    st.timer = null;
  }

  reset(tabId: string): void {
    this.dispose(tabId);
    this.tabs.delete(tabId);
  }
}

export const generations = new GenerationManager();