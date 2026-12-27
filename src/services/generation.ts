import { ipc } from "./ipc";

interface TabGeneration {
  generation: number;
  docId: number;
  timer: number | null;
}

const COALESCE_MS = 80;

/**
 * Per-tab render generation with 80ms coalesced cancel_render_generation.
 * Generation is monotonically increasing for the lifetime of a tabId (never resets to 0 on doc switch / reset),
 * matching the backend viewport ledger (`viewport.generation` only moves forward).
 */
class GenerationManager {
  private tabs = new Map<string, TabGeneration>();

  current(tabId: string): number {
    return this.tabs.get(tabId)?.generation ?? 0;
  }

  /** Increment local generation immediately; backend cancel is coalesced/immediate. */
  bump(tabId: string, docId: number, immediate = false): number {
    let st = this.tabs.get(tabId);
    if (!st) {
      st = { generation: 0, docId, timer: null };
      this.tabs.set(tabId, st);
    }
    if (st.docId !== docId) {
      const prevDocId = st.docId;
      const prevGen = st.generation;
      if (st.timer != null) {
        window.clearTimeout(st.timer);
        st.timer = null;
      }
      // 同一 tabId 换了 docId 时，用各自的 docId 通知旧视口取消 < prevGen 的旧任务。
      if (prevGen > 0) {
        void ipc.cancelRenderGeneration(tabId, prevDocId, prevGen).catch(() => undefined);
      }
      st.docId = docId;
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

  /** 清理待发送的定时器但保留已递增的 generation 高水位，避免重开后代际回退触发后端 409。 */
  reset(tabId: string): void {
    this.dispose(tabId);
  }
}

export const generations = new GenerationManager();