import { createContext, useContext } from "react";
import type { AdapterRuntime } from "./adapter";

export const AdapterContext = createContext<AdapterRuntime | null>(null);

export function useCurrentAdapter(): AdapterRuntime {
  const a = useContext(AdapterContext);
  if (!a) throw new Error("AdapterContext missing");
  return a;
}