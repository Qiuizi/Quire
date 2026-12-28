//! M2 annotation store: backend-backed annotations keyed by docKey (canonical document identity).
//! M1 localStorage rows (quire.annotations.v1) are migrated once per path; the legacy key is never modified.

import { createStore } from "../lib/store";
import { canonicalPath } from "../lib/recent";
import { isTauri } from "../services/env";
import { ipcM2 } from "../services/ipcM2";
import { m2ErrorCode, type AnchorState, type BackendAnnotation, type BackendAnnotationInput, type M2Anchor } from "../services/contractM2";
import type { Annotation, HighlightColor } from "../viewers/adapter";
import { LocalAnnotationStore } from "../viewers/shared/annotations";

export type { AnchorState };
const MIGRATED_KEY = "quire.annotations.m2-migrated.v1";
const VALID_KINDS = new Set(["pdf", "text", "docx", "pptx", "xlsx", "epub", "csv"]);

export interface DocAnnState {
  status: "idle" | "loading" | "ready" | "error";
  docKey: string;
  items: Annotation[];
  errorCode: string | null;
  errorMessage: string | null;
}

interface AnnotationStoreState {
  docs: Record<string, DocAnnState>;
  pulse: { id: string; nonce: number } | null;
  lastColor: HighlightColor;
}

const EMPTY_DOC: DocAnnState = { status: "idle", docKey: "", items: [], errorCode: null, errorMessage: null };

const store = createStore<AnnotationStoreState>(
  "quire.annotations.m2.v1",
  (raw) => (raw && typeof raw === "object" ? (raw as AnnotationStoreState) : { docs: {}, pulse: null, lastColor: "amber" as HighlightColor }),
  () => ({ docs: {}, pulse: null, lastColor: "amber" as HighlightColor }),
  { persist: false },
);

const keyCache = new Map<string, Promise<string>>();
const loadingPromises = new Map<string, Promise<void>>();
let pulseTimer = 0;

export function normalizeColor(c: string): HighlightColor {
  if (c === "amber" || c === "mist" || c === "sage" || c === "lotus") return c;
  if (c === "blue") return "mist";
  if (c === "rose") return "lotus";
  return "amber";
}

export function normalizeAnchor(raw: unknown): M2Anchor | null {
  if (!raw || typeof raw !== "object") return null;
  const kind = (raw as { kind?: unknown }).kind;
  return typeof kind === "string" && VALID_KINDS.has(kind) ? (raw as M2Anchor) : null;
}

export function fromBackendAnnotation(b: BackendAnnotation): Annotation {
  return {
    id: b.id,
    kind: b.kind,
    color: normalizeColor(b.color),
    quote: b.quote,
    ...(b.note ? { note: b.note } : {}),
    page: typeof b.page === "number" && b.page > 0 ? b.page - 1 : null,
    anchor: b.anchor ?? null,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    ...(b.quotePrefix ? { quotePrefix: b.quotePrefix } : {}),
    ...(b.quoteSuffix ? { quoteSuffix: b.quoteSuffix } : {}),
    anchorState: b.anchorState,
    orphaned: b.orphaned,
  };
}

export function toBackendInput(
  input: Pick<Annotation, "kind" | "color" | "quote" | "anchor" | "note" | "quotePrefix" | "quoteSuffix">,
  id?: string,
): BackendAnnotationInput {
  return {
    ...(id ? { id } : {}),
    kind: input.kind,
    color: normalizeColor(input.color),
    quote: input.quote,
    ...(input.quotePrefix ? { quotePrefix: input.quotePrefix } : {}),
    ...(input.quoteSuffix ? { quoteSuffix: input.quoteSuffix } : {}),
    ...(input.note ? { note: input.note } : {}),
    anchor: normalizeAnchor(input.anchor),
  };
}

export function resolveDocKey(docId: number, rev: number): Promise<string> {
  if (!isTauri) return Promise.resolve(`preview:${docId}:${rev}`);
  const k = `${docId}:${rev}`;
  const hit = keyCache.get(k);
  if (hit) return hit;
  const p = ipcM2
    .documentResolve(docId, rev)
    .then((id) => id.docKey)
    .catch((e) => {
      keyCache.delete(k);
      throw e;
    });
  keyCache.set(k, p);
  return p;
}

export function getDocState(docKey: string | null): DocAnnState {
  if (!docKey) return EMPTY_DOC;
  return store.get().docs[docKey] ?? { ...EMPTY_DOC, docKey };
}

export function useDocAnnotations(docKey: string | null): DocAnnState {
  const state = store.use();
  if (!docKey) return EMPTY_DOC;
  return state.docs[docKey] ?? { ...EMPTY_DOC, docKey };
}

export function subscribeDocAnnotations(fn: () => void): () => void {
  return store.subscribe(fn);
}

export function useAnnotationPulse(): { id: string; nonce: number } | null {
  return store.use().pulse;
}

export function useLastHighlightColor(): HighlightColor {
  return store.use().lastColor;
}

export function setLastHighlightColor(color: HighlightColor): void {
  const cur = store.get();
  if (cur.lastColor !== color) store.set({ ...cur, lastColor: color });
}

export function markPulse(id: string): void {
  const cur = store.get();
  store.set({ ...cur, pulse: { id, nonce: (cur.pulse?.nonce ?? 0) + 1 } });
  if (pulseTimer) window.clearTimeout(pulseTimer);
  pulseTimer = window.setTimeout(() => {
    const s = store.get();
    if (s.pulse?.id === id) store.set({ ...s, pulse: null });
  }, 950);
}

function patchDoc(docKey: string, next: DocAnnState): void {
  store.set({ ...store.get(), docs: { ...store.get().docs, [docKey]: next } });
}

function readMigrated(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(MIGRATED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

function writeMigrated(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(MIGRATED_KEY, JSON.stringify(map));
  } catch {
    /* marker is best-effort; duplicate migration is prevented by quote+createdAt check below */
  }
}

function legacyToInput(item: Annotation, docKind: string): BackendAnnotationInput {
  const anchor = normalizeAnchor(item.anchor);
  const fallback: M2Anchor | null =
    anchor ??
    (docKind === "pdf"
      ? { kind: "pdf", page: Math.max(1, (item.page ?? 0) + 1), rects: [] }
      : null);
  return toBackendInput({
    kind: item.kind === "note" ? "note" : item.kind === "underline" ? "underline" : item.kind === "strikeout" ? "strikeout" : "highlight",
    color: normalizeColor(item.color),
    quote: item.quote,
    note: item.note,
    anchor: fallback,
  });
}

/** Migrate M1 local rows for this path once; old localStorage key stays untouched. */
async function migrateLegacy(docKey: string, path: string, docKind: string, existing: Annotation[]): Promise<Annotation[]> {
  const legacy = new LocalAnnotationStore(path).listSync();
  if (legacy.length === 0) return existing;
  const migrated = readMigrated();
  const pKey = canonicalPath(path);
  const done = new Set(migrated[pKey] ?? []);
  const out = [...existing];
  let changed = false;
  for (const item of legacy) {
    if (done.has(item.id)) continue;
    const dup = out.find((a) => a.quote === item.quote && a.createdAt === item.createdAt);
    if (dup) {
      done.add(item.id);
      changed = true;
      continue;
    }
    try {
      const saved = await ipcM2.annotationsPut(docKey, legacyToInput(item, docKind));
      out.push(fromBackendAnnotation(saved));
      done.add(item.id);
      changed = true;
    } catch {
      /* leave un-migrated so a later retry can finish; old data remains in quire.annotations.v1 */
      changed = true;
      break;
    }
  }
  if (changed) {
    migrated[pKey] = [...done];
    writeMigrated(migrated);
  }
  return out;
}

export function loadDocAnnotations(docKey: string, path: string, docKind: string): Promise<void> {
  const cur = getDocState(docKey);
  if (cur.status === "ready") return Promise.resolve();
  const inflight = loadingPromises.get(docKey);
  if (inflight) return inflight;
  patchDoc(docKey, { ...cur, docKey, status: "loading", errorCode: null, errorMessage: null });
  const p = (async () => {
    try {
      const raw = await ipcM2.annotationsList(docKey);
      let items = raw.map(fromBackendAnnotation);
      items = await migrateLegacy(docKey, path, docKind, items);
      patchDoc(docKey, { docKey, status: "ready", items, errorCode: null, errorMessage: null });
    } catch (e) {
      const code = m2ErrorCode(e) ?? "DB_ERROR";
      patchDoc(docKey, {
        docKey,
        status: "error",
        items: [],
        errorCode: code,
        errorMessage: typeof (e as { message?: unknown })?.message === "string" ? String((e as { message: string }).message) : "",
      });
    } finally {
      loadingPromises.delete(docKey);
    }
  })();
  loadingPromises.set(docKey, p);
  return p;
}

export function reloadDocAnnotations(docKey: string): void {
  const cur = getDocState(docKey);
  patchDoc(docKey, { ...cur, status: "idle" });
}

export async function putDocAnnotation(docKey: string, input: BackendAnnotationInput): Promise<Annotation> {
  const saved = fromBackendAnnotation(await ipcM2.annotationsPut(docKey, input));
  const cur = getDocState(docKey);
  const list = cur.items.some((a) => a.id === saved.id)
    ? cur.items.map((a) => (a.id === saved.id ? saved : a))
    : [...cur.items, saved];
  patchDoc(docKey, { docKey, status: "ready", items: list, errorCode: null, errorMessage: null });
  return saved;
}

export async function deleteDocAnnotation(docKey: string, id: string): Promise<void> {
  await ipcM2.annotationsDelete(docKey, id);
  const cur = getDocState(docKey);
  patchDoc(docKey, { ...cur, docKey, items: cur.items.filter((a) => a.id !== id) });
}

export async function restoreDocAnnotation(docKey: string, id: string): Promise<Annotation> {
  const saved = fromBackendAnnotation(await ipcM2.annotationsRestore(docKey, id));
  const cur = getDocState(docKey);
  const list = cur.items.some((a) => a.id === saved.id)
    ? cur.items.map((a) => (a.id === saved.id ? saved : a))
    : [...cur.items, saved];
  patchDoc(docKey, { docKey, status: "ready", items: list, errorCode: null, errorMessage: null });
  return saved;
}

export async function exportDocAnnotationsMarkdown(
  docKey: string,
  ids: string[] | null,
  targetPath: string,
  filtered: boolean,
  overwriteExisting: boolean,
) {
  return ipcM2.annotationsExportMarkdown(docKey, ids, targetPath, filtered, overwriteExisting);
}