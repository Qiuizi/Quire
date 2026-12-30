export interface HtmlToolbarState {
  view: "preview" | "source";
  editing: boolean;
  dirty: boolean;
  showLineNumbers: boolean;
  canEdit: boolean;
  status: string;
}
export const HTML_TOOLBAR_DEFAULT: HtmlToolbarState = { view: "preview", editing: false, dirty: false, showLineNumbers: true, canEdit: true, status: "安全预览" };
export function htmlToolbarKey(path: string): string { return String(path ?? "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase(); }
const states = new Map<string, HtmlToolbarState>();
export function getHtmlToolbarState(key: string): HtmlToolbarState | undefined { return states.get(key); }
export function publishHtmlToolbarState(key: string, state: HtmlToolbarState): void {
  states.set(key, state);
  window.dispatchEvent(new CustomEvent("quire:html-state", { detail: { ...state, key } }));
}
export function sendHtmlCommand(key: string, cmd: string, arg?: unknown): void {
  window.dispatchEvent(new CustomEvent("quire:html-command", { detail: { key, cmd, arg } }));
}
