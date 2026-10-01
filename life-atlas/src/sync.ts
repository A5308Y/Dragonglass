import { type App, normalizePath, TFile } from "obsidian";
import { monthsIn, syncWindow, type Day, type DayRange } from "./domain/dates";
import {
  COLLECTIONS,
  applyWindow,
  emptyMonth,
  parseMonthFile,
  serializeMonthFile,
  type CollectionName,
  type OuraRecord,
} from "./domain/store";
import type { OuraApi } from "./oura/api";
import { OuraAuthError } from "./oura/auth";
import type { OuraSettings } from "./settings";

export interface SyncResult {
  window: DayRange;
  counts: Partial<Record<CollectionName, number>>;
  failed: { collection: CollectionName; message: string }[];
  filesWritten: number;
}

/**
 * Fetch the sync window for every collection and fold it into the month
 * files. A collection that fails is left untouched on disk, and the last-sync
 * day only moves forward when everything succeeded, so the next run retries.
 */
export async function runSync(app: App, api: OuraApi, settings: OuraSettings, today: Day): Promise<SyncResult> {
  const window = syncWindow(today, settings.lastSyncDay, settings.initialDays, settings.overlapDays);
  const fetched = new Map<CollectionName, OuraRecord[]>();
  const failed: SyncResult["failed"] = [];

  for (const collection of COLLECTIONS) {
    try {
      fetched.set(collection, await api.fetchCollection(collection, window));
    } catch (e) {
      if (e instanceof OuraAuthError) throw e;
      failed.push({ collection, message: (e as Error).message });
    }
  }
  if (fetched.size === 0) throw new Error(failed[0]?.message ?? "Nothing fetched");

  await ensureFolder(app, settings.dataFolder);
  let filesWritten = 0;
  for (const month of monthsIn(window)) {
    const path = normalizePath(`${settings.dataFolder}/${month}.json`);
    const existing = app.vault.getFileByPath(path);
    const before = existing ? await app.vault.read(existing) : null;

    let file = before !== null ? parseMonthFile(before, month) : emptyMonth(month);
    for (const [collection, records] of fetched) {
      file = applyWindow(file, collection, window, records);
    }
    const after = serializeMonthFile(file);
    if (after === before) continue;
    if (existing) await app.vault.modify(existing, after);
    else await app.vault.create(path, after);
    filesWritten++;
  }

  if (failed.length === 0) settings.lastSyncDay = today;
  return {
    window,
    counts: Object.fromEntries([...fetched].map(([c, r]) => [c, r.length])),
    failed,
    filesWritten,
  };
}

async function ensureFolder(app: App, folder: string): Promise<void> {
  let path = "";
  for (const part of normalizePath(folder).split("/")) {
    path = path ? `${path}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) throw new Error(`${path} is a file, expected a folder`);
    if (!existing) await app.vault.createFolder(path);
  }
}
