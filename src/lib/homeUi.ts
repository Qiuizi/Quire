//! 首页筛选状态（内存态，不落盘）：返回首页时恢复上次搜索 / 位置筛选 / 收藏页。

import { createStore, type Store } from "./store";

export interface HomeUi {
  query: string;
  /** 位置筛选：完整目录路径（与原样字符串一致，比较时忽略大小写） */
  location: string | null;
  favoritesOnly: boolean;
}

export const homeUiStore: Store<HomeUi> = createStore<HomeUi>(
  "quire.homeui.v1",
  (raw) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return {
      query: typeof r.query === "string" ? r.query : "",
      location: typeof r.location === "string" && r.location ? r.location : null,
      favoritesOnly: r.favoritesOnly === true,
    };
  },
  () => ({ query: "", location: null, favoritesOnly: false }),
  { persist: false },
);

export function useHomeUi(): HomeUi {
  return homeUiStore.use();
}

export function setHomeUi(patch: Partial<HomeUi>): void {
  homeUiStore.patch(patch);
}

export function resetHomeUi(): void {
  homeUiStore.set({ query: "", location: null, favoritesOnly: false }, false);
}