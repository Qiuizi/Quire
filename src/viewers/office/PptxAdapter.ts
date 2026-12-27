import type { DocumentHandle } from "../adapter";
import { createOfficeAdapter } from "./OfficeAdapter";

export function createPptxAdapter(handle: DocumentHandle) {
  return createOfficeAdapter(handle);
}