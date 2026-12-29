//! M3-Fix: path-keyed code toolbar state bus so Row 2 never misses an early CodeViewer update.

export interface CodeToolbarState {
  languageName: string;
  canEdit: boolean;
  editing: boolean;
  status: string;
  largeFile: boolean;
  dirty?: boolean;
}

export const CODE_TOOLBAR_DEFAULT_STATE: CodeToolbarState = {
  languageName: "代码", canEdit: false, editing: false, status: "只读预览", largeFile: false,
};

export function codeToolbarKey(path: string): string {
  return String(path ?? "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

const states = new Map<string, CodeToolbarState>();
const listeners = new Set<(key: string, state: CodeToolbarState) => void>();

export function getCodeToolbarState(key: string): CodeToolbarState | undefined {
  return states.get(key);
}

export function publishCodeToolbarState(key: string, state: CodeToolbarState): void {
  states.set(key, state);
  for (const fn of listeners) {
    try { fn(key, state); } catch { /* ignore listener errors */ }
  }
  window.dispatchEvent(new CustomEvent("quire:code-state", { detail: { ...state, key } }));
}

export function subscribeCodeToolbarState(fn: (key: string, state: CodeToolbarState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Ask the mounted CodeViewer for this path to republish its current state (covers late listener attach). */
export function requestCodeToolbarState(key: string): void {
  window.dispatchEvent(new CustomEvent("quire:code-state-request", { detail: { key } }));
}