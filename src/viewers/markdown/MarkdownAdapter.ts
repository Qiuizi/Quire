import type { DocumentHandle } from "../adapter";
import { FlowAdapter } from "../shared/flowAdapter";
import FlowView from "../flow/FlowView";

export function createMarkdownAdapter(handle: DocumentHandle): FlowAdapter {
  return new FlowAdapter(handle, FlowView);
}