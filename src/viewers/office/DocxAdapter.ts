import type { DocumentHandle } from "../adapter";
import { createOfficeAdapter } from "./OfficeAdapter";

export function createDocxAdapter(handle: DocumentHandle) {
  return createOfficeAdapter(handle);
}