export interface ImageToolbarState { format: string; width: number; height: number; zoom: number; rotation: number; canPrev: boolean; canNext: boolean; index: number; total: number; animated: boolean; playing: boolean; fitActive: boolean; }
export function imageToolbarKey(path: string): string { return String(path ?? "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase(); }
const states = new Map<string, ImageToolbarState>();
export function getImageToolbarState(key: string): ImageToolbarState | undefined { return states.get(key); }
export function publishImageToolbarState(key: string, s: ImageToolbarState): void { states.set(key, s); window.dispatchEvent(new CustomEvent("quire:image-state", { detail: { ...s, key } })); }
export function sendImageCommand(key: string, cmd: string, arg?: unknown): void { window.dispatchEvent(new CustomEvent("quire:image-command", { detail: { key, cmd, arg } })); }
