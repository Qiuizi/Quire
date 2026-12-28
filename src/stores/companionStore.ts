//! M3-B companion note API façade (default notes dir when targetDir is null).
import { isTauri } from "../services/env";
import { ipcM3 } from "../services/ipcM3";
import type { CompanionNote } from "../services/contractM3";

export async function getCompanionNote(sourceDocKey: string): Promise<CompanionNote | null> {
  if (!isTauri) return null;
  return ipcM3.companionNoteGet(sourceDocKey);
}

/** targetDir=null means backend app_data_dir/notes — never pollutes the source document folder. */
export async function createCompanionNote(sourceDocKey: string, targetDir: string | null = null): Promise<CompanionNote | null> {
  if (!isTauri) return null;
  return ipcM3.companionNoteCreate(sourceDocKey, targetDir);
}

export async function getOrCreateCompanionNote(sourceDocKey: string): Promise<CompanionNote | null> {
  const existing = await getCompanionNote(sourceDocKey);
  if (existing && !existing.noteMissing) return existing;
  return createCompanionNote(sourceDocKey, null);
}

export async function bindCompanionNote(sourceDocKey: string, noteDocKey?: string, notePath?: string): Promise<CompanionNote | null> {
  if (!isTauri) return null;
  return ipcM3.companionNoteBind(sourceDocKey, noteDocKey, notePath);
}

export async function unbindCompanionNote(sourceDocKey: string): Promise<void> {
  if (!isTauri) return;
  await ipcM3.companionNoteUnbind(sourceDocKey);
}