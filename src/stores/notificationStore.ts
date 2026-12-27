import { createStore } from "../lib/store";

export interface ToastItem {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
}

export interface DialogButton {
  label: string;
  primary?: boolean;
  onClick?: () => void;
}

export interface DialogItem {
  id: number;
  title: string;
  description: string;
  buttons: DialogButton[];
}

interface NotificationState {
  toasts: ToastItem[];
  dialogs: DialogItem[];
}

const store = createStore<NotificationState>(
  "quire.notifications.v1",
  (raw) => (raw && typeof raw === "object" ? (raw as NotificationState) : { toasts: [], dialogs: [] }),
  () => ({ toasts: [], dialogs: [] }),
  { persist: false },
);

let seq = 0;
const timers = new Map<number, number>();

function removeToast(id: number): void {
  const t = timers.get(id);
  if (t != null) window.clearTimeout(t);
  timers.delete(id);
  const cur = store.get();
  store.set({ ...cur, toasts: cur.toasts.filter((x) => x.id !== id) });
}

export function toast(
  message: string,
  opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number },
): number {
  const id = ++seq;
  const item: ToastItem = {
    id,
    message,
    actionLabel: opts?.actionLabel,
    onAction: opts?.onAction,
    durationMs: opts?.durationMs ?? (opts?.actionLabel ? 8000 : 4000),
  };
  const cur = store.get();
  store.set({ ...cur, toasts: [...cur.toasts.slice(-3), item] });
  timers.set(id, window.setTimeout(() => removeToast(id), item.durationMs));
  return id;
}

export function dismissToast(id: number): void {
  removeToast(id);
}

export function runToastAction(id: number): void {
  const item = store.get().toasts.find((t) => t.id === id);
  removeToast(id);
  item?.onAction?.();
}

export function showDialog(input: { title: string; description: string; buttons: DialogButton[] }): number {
  const id = ++seq;
  const cur = store.get();
  store.set({ ...cur, dialogs: [...cur.dialogs, { id, ...input }] });
  return id;
}

export function dismissDialog(id: number): void {
  const cur = store.get();
  store.set({ ...cur, dialogs: cur.dialogs.filter((d) => d.id !== id) });
}

export function useNotifications(): NotificationState {
  return store.use();
}

export function clearAllNotifications(): void {
  timers.forEach((t) => window.clearTimeout(t));
  timers.clear();
  store.set({ toasts: [], dialogs: [] });
}