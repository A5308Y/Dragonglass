import { type App, normalizePath } from "obsidian";
import type { CollectionName, Core, DayRange, OuraRecord } from "./elm/core";
import { type OuraApi, OuraApiError } from "./oura/api";
import { OuraAuthError } from "./oura/auth";
import type { LifeAtlasSettings } from "./domain/settings";
import { ensureFolder } from "./vault";

export interface SyncResult {
  window: DayRange;
  /** Every day something was fetched for: longer than `window` when a new collection was fetched from the start. */
  days: DayRange;
  counts: Partial<Record<CollectionName, number>>;
  failed: { collection: CollectionName; message: string }[];
  /** Collections the Oura connection doesn't allow, which the rest can do without. */
  notShared: CollectionName[];
  filesWritten: number;
  /** Whether last night's sleep score is there: Oura has it once the ring has synced. */
  nightIn: boolean;
}

/** Left out without failing the import when Oura refuses them: each has a permission of its own that can be switched off. */
const OPTIONAL: readonly CollectionName[] = ["workout", "session"];

/**
 * Run the core's import plan and fold the results into the month files. A
 * collection that fails is left untouched on disk, and the last-sync day only
 * moves forward when everything succeeded, so the next run retries. A `light` run
 * only looks at yesterday and today: the day's later runs, after a whole one.
 */
export async function runSync(
  app: App,
  core: Core,
  api: OuraApi,
  settings: LifeAtlasSettings,
  today: string,
  firstStoredDay: string | null,
  light = false,
): Promise<SyncResult> {
  const plan = await core.call("importPlan", {
    today,
    lastSyncDay: settings.lastSyncDay,
    initialDays: settings.initialDays,
    overlapDays: light ? Math.min(1, settings.overlapDays) : settings.overlapDays,
    firstStoredDay,
    // Going back to the first stored day is for the whole run.
    backfilled: light ? [...OPTIONAL] : settings.backfilled,
  });

  const fetched: Partial<Record<CollectionName, OuraRecord[]>> = {};
  const failed: SyncResult["failed"] = [];
  const notShared: CollectionName[] = [];
  for (const request of plan.requests) {
    if (failed.some((f) => f.collection === request.collection)) continue;
    try {
      const records = await api.fetchAll(request.collection, request.params);
      fetched[request.collection] = [...(fetched[request.collection] ?? []), ...records];
    } catch (e) {
      if (e instanceof OuraAuthError) throw e;
      delete fetched[request.collection];
      if (OPTIONAL.includes(request.collection) && e instanceof OuraApiError && (e.status === 401 || e.status === 403)) {
        notShared.push(request.collection);
        continue;
      }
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
    const result = await core.call("applyMonth", { month, existing, windows: plan.windows, fetched });
    if (!result.changed) continue;
    if (file) await app.vault.modify(file, result.text);
    else await app.vault.create(path, result.text);
    filesWritten++;
  }

  if (failed.length === 0) settings.lastSyncDay = today;
  if (!light) {
    settings.backfilled = [...new Set([...settings.backfilled, ...OPTIONAL.filter((collection) => fetched[collection])])];
  }
  return {
    window: plan.window,
    days: plan.days,
    counts: Object.fromEntries(Object.entries(fetched).map(([c, r]) => [c, r.length])),
    failed,
    notShared,
    filesWritten,
    nightIn: (fetched.daily_sleep ?? []).some((record) => record.day === today && typeof record.score === "number"),
  };
}
