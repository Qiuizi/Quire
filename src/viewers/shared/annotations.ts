import { canonicalPath } from "../../lib/recent";
import type { Annotation } from "../adapter";

const KEY = "quire.annotations.v1";

type MapStore = Record<string, Annotation[]>;

function load(): MapStore {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as MapStore;
  } catch {
    return {};
  }
}

function save(map: MapStore): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* storage failure keeps session copy only */
  }
}

/** Local-only annotation persistence (M1 never writes back to source documents). */
export class LocalAnnotationStore {
  private map: MapStore = load();
  private listeners = new Set<() => void>();

  constructor(private readonly path: string) {}

  private key(): string {
    return canonicalPath(this.path);
  }

  listSync(): Annotation[] {
    return this.map[this.key()] ?? [];
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    save(this.map);
    this.listeners.forEach((fn) => fn());
  }

  async list(): Promise<Annotation[]> {
    return [...this.listSync()];
  }

  async add(input: Omit<Annotation, "id" | "createdAt">): Promise<Annotation> {
    const ann: Annotation = {
      ...input,
      id: `an-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    this.map = { ...this.map, [this.key()]: [...this.listSync(), ann] };
    this.emit();
    return ann;
  }

  async update(id: string, patch: Partial<Annotation>): Promise<Annotation> {
    const items = this.listSync();
    const idx = items.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error("annotation not found");
    const next = { ...items[idx], ...patch, id: items[idx].id, createdAt: items[idx].createdAt };
    const list = items.map((a, i) => (i === idx ? next : a));
    this.map = { ...this.map, [this.key()]: list };
    this.emit();
    return next;
  }

  async remove(id: string): Promise<void> {
    const list = this.listSync().filter((a) => a.id !== id);
    this.map = { ...this.map, [this.key()]: list };
    this.emit();
  }
}