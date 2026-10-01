// The monthly JSON cache: Oura/data/YYYY-MM.json. Pure functions only; the
// plugin layer does the reading and writing.

import { inRange, type Day, type DayRange, type Month, monthOf } from "./dates";

export type OuraRecord = Record<string, unknown>;

export const COLLECTIONS = [
  "daily_sleep",
  "sleep",
  "daily_readiness",
  "daily_activity",
  "heartrate",
] as const;

export type CollectionName = (typeof COLLECTIONS)[number];

export interface MonthFile {
  schema: 1;
  month: Month;
  collections: Partial<Record<CollectionName, OuraRecord[]>>;
}

interface CollectionSpec {
  keyOf(record: OuraRecord): string | null;
  dayOf(record: OuraRecord): Day | null;
}

const byIdAndDay: CollectionSpec = {
  keyOf: (r) => str(r.id),
  dayOf: (r) => str(r.day),
};

// Heart-rate samples have no id. Oura returns their timestamps in UTC, so the
// day (and with it the month file) is the UTC date of the sample.
const byTimestamp: CollectionSpec = {
  keyOf: (r) => str(r.timestamp),
  dayOf: (r) => str(r.timestamp)?.slice(0, 10) ?? null,
};

export const SPECS: Record<CollectionName, CollectionSpec> = {
  daily_sleep: byIdAndDay,
  sleep: byIdAndDay,
  daily_readiness: byIdAndDay,
  daily_activity: byIdAndDay,
  heartrate: byTimestamp,
};

export function emptyMonth(month: Month): MonthFile {
  return { schema: 1, month, collections: {} };
}

/**
 * Replace everything a fetch covered. Cached records whose day falls inside
 * `window` are dropped and the fetched ones put in their place, so records
 * Oura deleted or merged (e.g. a nap folded into a night) disappear too.
 * Records outside the window are kept. Fetched records that belong to another
 * month or lack a key are ignored.
 */
export function applyWindow(
  file: MonthFile,
  collection: CollectionName,
  window: DayRange,
  fetched: readonly OuraRecord[],
): MonthFile {
  const spec = SPECS[collection];
  const byKey = new Map<string, OuraRecord>();

  for (const record of file.collections[collection] ?? []) {
    const key = spec.keyOf(record);
    const day = spec.dayOf(record);
    if (key === null || day === null || inRange(day, window)) continue;
    byKey.set(key, record);
  }
  for (const record of fetched) {
    const key = spec.keyOf(record);
    const day = spec.dayOf(record);
    if (key === null || day === null || monthOf(day) !== file.month) continue;
    byKey.set(key, record);
  }

  const records = [...byKey.entries()]
    .sort(([ka, a], [kb, b]) => compare(spec.dayOf(a)!, spec.dayOf(b)!) || compare(ka, kb))
    .map(([, record]) => record);

  const collections = { ...file.collections };
  if (records.length > 0) collections[collection] = records;
  else delete collections[collection];
  return { ...file, collections };
}

export function parseMonthFile(text: string, month: Month): MonthFile {
  const data: unknown = JSON.parse(text);
  if (!isObject(data) || data.schema !== 1 || !isObject(data.collections)) {
    throw new Error(`Unrecognised Oura month file for ${month}`);
  }
  const collections: MonthFile["collections"] = {};
  for (const name of COLLECTIONS) {
    const records = data.collections[name];
    if (Array.isArray(records)) collections[name] = records.filter(isObject);
  }
  return { schema: 1, month, collections };
}

/**
 * One record per line: small diffs under git or file sync, and still
 * readable, unlike a fully pretty-printed year of heart-rate samples.
 */
export function serializeMonthFile(file: MonthFile): string {
  const sections = COLLECTIONS.flatMap((name) => {
    const records = file.collections[name];
    if (!records || records.length === 0) return [];
    const lines = records.map((r) => `      ${JSON.stringify(r)}`).join(",\n");
    return [`    ${JSON.stringify(name)}: [\n${lines}\n    ]`];
  });
  const body = sections.length > 0 ? `{\n${sections.join(",\n")}\n  }` : "{}";
  return `{\n  "schema": 1,\n  "month": ${JSON.stringify(file.month)},\n  "collections": ${body}\n}\n`;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
