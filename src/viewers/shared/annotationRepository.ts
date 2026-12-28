//! Adapter-facing annotation repository.
//! Tauri runtime → M2 SQLite backend (annotationStore, docKey resolved via document_resolve).
//! Browser preview → M1 LocalAnnotationStore so preview stays usable without a backend.

import { isTauri } from "../../services/env";
import { toBackendInput } from "../../stores/annotationStore";
import {
  deleteDocAnnotation,
  getDocState,
  loadDocAnnotations,
  putDocAnnotation,
  resolveDocKey,
  restoreDocAnnotation,
  subscribeDocAnnotations,
} from "../../stores/annotationStore";
import type { Annotation, DocumentHandle } from "../adapter";
import { LocalAnnotationStore } from "./annotations";

export interface AnnotationRepository {
  list(): Promise<Annotation[]>;
  add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation>;
  update(id: string, patch: Partial<Annotation>): Promise<Annotation>;
  remove(id: string): Promise<void>;
  restore(id: string): Promise<Annotation>;
  ensureDocKey(): Promise<string | null>;
  dispose(): void;
}

function signature(items: Annotation[]): string {
  return items.map((a) => `${a.id}:${a.color}:${a.kind}:${a.note ?? ""}:${a.orphaned ? 1 : 0}`).join("|");
}

export function createAnnotationRepository(
  getHandle: () => DocumentHandle,
  notify: () => void,
): AnnotationRepository {
  const local = new LocalAnnotationStore(getHandle().path);
  let boundDocKey: string | null = null;
  let offStore: (() => void) | null = null;
  let lastSig = "";

  const bind = (docKey: string): void => {
    if (boundDocKey === docKey) return;
    offStore?.();
    boundDocKey = docKey;
    lastSig = signature(getDocState(docKey).items);
    offStore = subscribeDocAnnotations(() => {
      if (!boundDocKey) return;
      const st = getDocState(boundDocKey);
      const sig = `${st.status}:${st.errorCode ?? ""}:${signature(st.items)}`;
      if (sig === lastSig) return;
      lastSig = sig;
      notify();
    });
  };

  const ensureDocKey = async (): Promise<string | null> => {
    if (!isTauri) return null;
    const h = getHandle();
    const docKey = await resolveDocKey(h.docId, h.rev);
    bind(docKey);
    return docKey;
  };

  const ensureLoaded = async (): Promise<string | null> => {
    const docKey = await ensureDocKey();
    if (!docKey) return null;
    const h = getHandle();
    await loadDocAnnotations(docKey, h.path, h.kind);
    return docKey;
  };

  return {
    async list(): Promise<Annotation[]> {
      if (!isTauri) return local.list();
      const docKey = await ensureLoaded();
      if (!docKey) return [];
      return getDocState(docKey).items;
    },
    async add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> {
      if (!isTauri) {
        const a = await local.add(input);
        notify();
        return a;
      }
      const docKey = await ensureLoaded();
      if (!docKey) throw new Error("document not resolved");
      const saved = await putDocAnnotation(docKey, toBackendInput(input));
      notify();
      return saved;
    },
    async update(id: string, patch: Partial<Annotation>): Promise<Annotation> {
      if (!isTauri) {
        const a = await local.update(id, patch);
        notify();
        return a;
      }
      const docKey = await ensureLoaded();
      if (!docKey) throw new Error("document not resolved");
      const cur = getDocState(docKey).items.find((a) => a.id === id);
      if (!cur) throw new Error("annotation not found");
      const merged: Annotation = { ...cur, ...patch, id: cur.id, createdAt: cur.createdAt };
      const saved = await putDocAnnotation(docKey, toBackendInput(merged, id));
      notify();
      return saved;
    },
    async remove(id: string): Promise<void> {
      if (!isTauri) {
        await local.remove(id);
        notify();
        return;
      }
      const docKey = await ensureDocKey();
      if (!docKey) return;
      await deleteDocAnnotation(docKey, id);
      notify();
    },
    async restore(id: string): Promise<Annotation> {
      if (!isTauri) throw new Error("preview restore unsupported");
      const docKey = await ensureDocKey();
      if (!docKey) throw new Error("document not resolved");
      const saved = await restoreDocAnnotation(docKey, id);
      notify();
      return saved;
    },
    ensureDocKey,
    dispose(): void {
      offStore?.();
      offStore = null;
      boundDocKey = null;
    },
  };
}