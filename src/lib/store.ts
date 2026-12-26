//! 极小的本地存储外部 store：localStorage 持久化 + React useSyncExternalStore。
//! 读取失败（损坏 JSON / 无 storage）只回退到内存默认值，绝不自动写回覆盖原数据。

import { useSyncExternalStore } from "react";

export interface Store<T> {
  get(): T;
  set(next: T, persist?: boolean): void;
  subscribe(fn: () => void): () => void;
  /** 单 store 里存对象时的便捷补丁更新 */
  patch(patch: Partial<T>): void;
  reload(): void;
  use(): T;
}

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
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

  const store: Store<T> = {
    get: read,
    set(next, persist = true) {
      loaded = true;
      value = next;
      if (persist && persistEnabled && storageAvailable()) {
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* 存储不可写：当前会话仍可用，下次启动会回到旧数据 */
        }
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
      loaded = false;
      value = null;
      emit();
    },
    use() {
      return useSyncExternalStore(store.subscribe, store.get, store.get);
    },
  };
  return store;
}