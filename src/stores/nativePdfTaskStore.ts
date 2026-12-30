import { useSyncExternalStore } from "react";
import { ipcM3 } from "../services/ipcM3";
import { ipcV040 } from "../services/ipcV040";
export interface NativeExportTask { requestId: string; label: string; percent: number; status: "running" | "done" | "cancelled" | "failed"; targetPath?: string; pageCount?: number; message?: string; warnings: string[]; assetsDir?: string | null; imageCount?: number; kind?: "pdf" | "markdown"; includeAnnotations?: boolean; }
const tasks = new Map<string, NativeExportTask>();
const listeners = new Set<() => void>();
const EMPTY_SNAPSHOT: NativeExportTask[] = [];
let snapshot: NativeExportTask[] = EMPTY_SNAPSHOT;
function rebuildSnapshot() { snapshot = tasks.size === 0 ? EMPTY_SNAPSHOT : [...tasks.values()].slice(-4); }
function emit() { rebuildSnapshot(); listeners.forEach((f) => f()); }
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function getSnapshot() { return snapshot; }
export function useNativeExportTasks(): NativeExportTask[] { return useSyncExternalStore(subscribe, getSnapshot, getSnapshot); }
let seq = 0;
export function createNativeExportTask(label: string): string { const requestId = `native-export-${Date.now()}-${++seq}`; tasks.set(requestId, { requestId, label, percent: 0, status: "running", warnings: [] }); emit(); return requestId; }
export function updateNativeExportTask(requestId: string, p: Partial<NativeExportTask>): void { const t = tasks.get(requestId); if (!t) return; tasks.set(requestId, { ...t, ...p }); emit(); }
export async function cancelNativeExportTask(requestId: string): Promise<void> { try { await ipcM3.printExportCancel(requestId); } catch { try { await ipcV040.cancelMarkdownExport(requestId); } catch { /* ignore */ } } }
export function removeNativeExportTask(requestId: string): void { tasks.delete(requestId); emit(); }
/** Test helper: clear all native export tasks and restore the stable empty snapshot. */
export function resetNativeExportTasks(): void { tasks.clear(); snapshot = EMPTY_SNAPSHOT; listeners.forEach((f) => f()); }