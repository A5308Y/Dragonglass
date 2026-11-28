import { type App, normalizePath } from "obsidian";
import type { CollectionName, Core, DayRange, OuraRecord } from "./elm/core";
import type { OuraApi } from "./oura/api";
import { OuraAuthError } from "./oura/auth";
import type { LifeAtlasSettings } from "./settings";
import { ensureFolder } from "./vault";

export interface SyncResult {
  window: DayRange;
  counts: Partial<Record<CollectionName, number>>;
  failed: { collection: CollectionName; message: string }[];
  filesWritten: number;
}

/**
 * Run the core's import plan and fold the results into the month files. A
 * collection that fails is left untouched on disk, and the last-sync day only
 * moves forward when everything succeeded, so the next run retries.
 */
export async function runSync(
  app: App,
  core: Core,
  api: OuraApi,
  settings: LifeAtlasSettings,
  today: string,
): Promise<SyncResult> {
  const plan = await core.call("importPlan", {
    today,
    lastSyncDay: settings.lastSyncDay,
    initialDays: settings.initialDays,
    overlapDays: settings.overlapDays,
  });

  const fetched: Partial<Record<CollectionName, OuraRecord[]>> = {};
  const failed: SyncResult["failed"] = [];
  for (const request of plan.requests) {
    if (failed.some((f) => f.collection === request.collection)) continue;
    try {
      const records = await api.fetchAll(request.collection, request.params);
      fetched[request.collection] = [...(fetched[request.collection] ?? []), ...records];
    } catch (e) {
      if (e instanceof OuraAuthError) throw e;
      delete fetched[request.collection];
      failed.push({ collection: request.collection, message: (e as Error).message });
    }
  }
  if (Object.keys(fetched).length === 0) throw new Error(failed[0]?.message ?? "Nothing fetched");

  await ensureFolder(app, settings.dataFolder);
  let filesWritten = 0;
  for (const month of plan.months) {
    const path = normalizePath(`${settings.dataFolder}/${month}.json`);
    const file = app.vault.getFileByPath(path);
    const existing = file ? await app.vault.read(file) : null;
    const result = await core.call("applyMonth", { month, existing, window: plan.window, fetched });
    if (!result.changed) continue;
    if (file) await app.vault.modify(file, result.text);
    else await app.vault.create(path, result.text);
    filesWritten++;
  }

  if (failed.length === 0) settings.lastSyncDay = today;
  return {
    window: plan.window,
    counts: Object.fromEntries(Object.entries(fetched).map(([c, r]) => [c, r.length])),
    failed,
    filesWritten,
  };
}
