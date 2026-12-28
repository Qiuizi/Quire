//! M3-D desktop open-files router: pending_open_take + quire://open-files share processedRequestIds.
import { isTauri } from "../../services/env";
import { ipcM3, onOpenFiles } from "../../services/ipcM3";
import type { OpenFileRequest } from "../../services/contractM3";

const processed = new Set<string>();

export function resetProcessedRequestIds(): void { processed.clear(); }

/** Filter out already seen requestIds and mark new ones processed (pure, shared by cold start and second instance). */
export function dedupeOpenRequests(requests: OpenFileRequest[], seen: Set<string> = processed): OpenFileRequest[] {
  const out: OpenFileRequest[] = [];
  for (const r of requests) {
    if (!r || !r.requestId || !r.path || seen.has(r.requestId)) continue;
    seen.add(r.requestId);
    out.push(r);
  }
  return out;
}

export async function routeOpenRequests(
  requests: OpenFileRequest[],
  openPath: (path: string) => Promise<void>,
  focusExisting?: (path: string, requests: OpenFileRequest[]) => Promise<void> | void,
): Promise<OpenFileRequest[]> {
  const fresh = dedupeOpenRequests(requests);
  for (const r of fresh) {
    try {
      if (focusExisting) await focusExisting(r.path, fresh);
      else await openPath(r.path);
    } catch { /* one bad path must not block the rest */ }
  }
  return fresh;
}

let mounted = false;
/** Mount order: register quire://open-files listener first, THEN call pending_open_take(). */
export async function mountOpenFilesRouter(
  openPath: (path: string) => Promise<void>,
  focusExisting?: (path: string, requests: OpenFileRequest[]) => Promise<void> | void,
): Promise<() => void> {
  if (mounted || !isTauri) return () => undefined;
  mounted = true;
  const unlisten = await onOpenFiles((requests) => { void routeOpenRequests(requests, openPath, focusExisting); });
  try {
    const pending = await ipcM3.pendingOpenTake();
    await routeOpenRequests(pending.requests ?? [], openPath, focusExisting);
  } catch { /* pending queue unavailable */ }
  return () => { unlisten(); mounted = false; };
}