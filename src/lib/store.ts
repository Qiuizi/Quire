//! 极小的本地存储外部 store：localStorage 持久化 + React useSyncExternalStore。
//! 读取失败（损坏 JSON / 无 storage）只回退到内存默认值，绝不自动写回覆盖原数据。
//! 写入失败（禁写 / 配额 / 序列化错误）时保留当前会话数据，并通过 status()/useStatus()
//! 把“未保存”状态送到界面；保存失败不会被当成成功，reload() 也不会丢掉未保存的会话数据。

import { useSyncExternalStore } from "react";

export interface StoreStatus {
  /** 本次会话有尚未成功写入 localStorage 的更改。 */
  dirty: boolean;
  /** 最近一次写入失败的原因；写入成功后清空。 */
  writeError: string | null;
}

export interface Store<T> {
  get(): T;
  set(next: T, persist?: boolean): void;
  subscribe(fn: () => void): () => void;
  /** 单 store 里存对象时的便捷补丁更新 */
  patch(patch: Partial<T>): void;
  reload(): void;
  use(): T;
  status(): StoreStatus;
  useStatus(): StoreStatus;
  /** 再次尝试把未保存的会话数据写回本地存储；成功返回 true。 */
  retry(): boolean;
}

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const s = String(e ?? "");
  return s || "localStorage write failed";
}

export function createStore<T>(
  key: string,
  normalize: (raw: unknown) => T,
  empty: () => T,
  opts?: { persist?: boolean },
): Store<T> {
  const persistEnabled = opts?.persist !== false;
  let value: T | null = null;
  let loaded = false;
  let dirty = false;
  let writeError: string | null = null;
  let statusSnapshot: StoreStatus = { dirty: false, writeError: null };
  const listeners = new Set<() => void>();

  const read = (): T => {
    if (loaded && value !== null) return value;
    loaded = true;
    if (!persistEnabled || !storageAvailable()) {
      value = empty();
      return value;
    }
    try {
      const raw = localStorage.getItem(key);
      value = raw == null ? empty() : normalize(JSON.parse(raw));
    } catch {
      // 损坏的数据留在原处不动；本次会话以空值运行
      value = empty();
    }
    return value;
  };

  const emit = () => {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        /* ignore */
      }
    });
  };

  const setStatus = (nextDirty: boolean, nextError: string | null): void => {
    if (statusSnapshot.dirty === nextDirty && statusSnapshot.writeError === nextError) return;
    statusSnapshot = { dirty: nextDirty, writeError: nextError };
  };

  const writeNow = (next: T): boolean => {
    if (!persistEnabled) {
      dirty = false;
      setStatus(false, null);
      return true;
    }
    if (!storageAvailable()) {
      dirty = true;
      setStatus(true, "本地存储不可用");
      return false;
    }
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(key, raw);
      dirty = false;
      setStatus(false, null);
      return true;
    } catch (e) {
      dirty = true;
      setStatus(true, errorText(e));
      return false;
    }
  };

  const store: Store<T> = {
    get: read,
    set(next, persist = true) {
      loaded = true;
      value = next;
      if (persist) {
        writeNow(next);
      }
      emit();
    },
    patch(patch) {
      store.set({ ...read(), ...patch });
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    reload() {
      // 保存失败后会话数据是唯一可恢复副本：reload 不得用旧磁盘内容覆盖它。
      if (dirty) {
        emit();
        return;
      }
      loaded = false;
      value = null;
      emit();
    },
    use() {
      return useSyncExternalStore(store.subscribe, store.get, store.get);
    },
    status() {
      return statusSnapshot;
    },
    useStatus() {
      return useSyncExternalStore(store.subscribe, store.status, store.status);
    },
    retry() {
      if (!dirty) return true;
      const next = read();
      const ok = writeNow(next);
      emit();
      return ok;
    },
  };
  return store;
}