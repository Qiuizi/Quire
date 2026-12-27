import type { DocumentHandle } from "../adapter";
import { createOfficeAdapter } from "./OfficeAdapter";

export function createXlsxAdapter(handle: DocumentHandle) {
  return createOfficeAdapter(handle);
}