import { daysBetween } from "../utils/date";
import { localDayOf } from "./progress";

/**
 * One small spot at home to clean, which Today offers as its easy suggestion every few days: "If in doubt,
 * clean a drawer." In any room, but never the whole room: about five minutes, so that starting is easy.
 * Nothing piles up: a spot not cleaned is simply offered again.
 */

export const CLEANUP_MINUTES = 5;
export const DEFAULT_CLEANUP_EVERY_DAYS = 2;
/** As shown on Today, so each says what to do. */
export const DEFAULT_CLEANUP_SPOTS: readonly string[] = [
  "Wipe the kitchen counter",
  "Clean a drawer",
  "Clear one surface in your room",
  "Clear the desk",
  "Clean the bathroom sink",
  "Tidy one shelf",
  "Throw out what’s old in the fridge",
  "Put away five things from the floor",
];

export const CLEANUP_ANSWERS = ["cleaned", "fine", "not-today"] as const;
export type CleanupAnswer = (typeof CLEANUP_ANSWERS)[number];

export interface CleanupStore {
  version: 1;
  /** When each spot was last cleaned (ISO), by its words. */
  cleaned: Record<string, string>;
  /** When each was last found clean enough (ISO). */
  fine: Record<string, string>;
  /** The last answer and when it was given (ISO); `cleaned` is false for "Not today". */
  answer: { at: string; cleaned: boolean } | null;
}

export interface CleanupOffer {
  spot: string;
  /** The local day it was last cleaned on, or empty. */
  lastCleaned: string;
}

export function emptyCleanupStore(): CleanupStore {
  return { version: 1, cleaned: {}, fine: {}, answer: null };
}

export function parseCleanupStore(raw: unknown): CleanupStore {
  const saved = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const answer = saved.answer as { at?: unknown; cleaned?: unknown } | null | undefined;
  return {
    version: 1,
    cleaned: parseTimes(saved.cleaned),
    fine: parseTimes(saved.fine),
    answer: isTime(answer?.at) && typeof answer?.cleaned === "boolean" ? { at: answer.at, cleaned: answer.cleaned } : null,
  };
}

/** What either device changed counts, a time taken back by Undo too; where both changed the same, the later one. */
export function mergeCleanupStores(base: CleanupStore, mine: CleanupStore, theirs: CleanupStore): CleanupStore {
  return {
    version: 1,
    cleaned: mergeTimes(base.cleaned, mine.cleaned, theirs.cleaned),
    fine: mergeTimes(base.fine, mine.fine, theirs.fine),
    answer: changed(base.answer, mine.answer, theirs.answer, (answer) => answer?.at),
  };
}

/** The spots as typed in the settings, one per line. */
export function parseCleanupSpots(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))];
}

/** Whole days between two cleanups; 0 never offers one, and anything unreadable is the default. */
export function parseCleanupEvery(value: unknown): number {
  const days = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof days === "number" && days >= 0 && days <= 365 ? Math.round(days) : DEFAULT_CLEANUP_EVERY_DAYS;
}

/**
 * The spot to offer today, or `null` when it isn't time. Dragonglass can't see what is dirty, so the one left
 * alone for longest comes first, new ones in the order of the settings. One that was fine today isn't asked about
 * again today.
 */
export function cleanupOffer(store: CleanupStore, spots: readonly string[], everyDays: number, today: string): CleanupOffer | null {
  if (everyDays <= 0 || !isDue(store, everyDays, today)) return null;
  const touched = (spot: string) => Math.max(timeOf(store.cleaned, spot), timeOf(store.fine, spot));
  const fineToday = (spot: string) => Object.hasOwn(store.fine, spot) && localDayOf(store.fine[spot]!) === today;
  const spot = spots.filter((entry) => !fineToday(entry)).sort((left, right) => touched(left) - touched(right))[0];
  if (!spot) return null;
  const cleaned = Object.hasOwn(store.cleaned, spot) ? store.cleaned[spot] : undefined;
  return { spot, lastCleaned: cleaned ? localDayOf(cleaned) ?? "" : "" };
}

export function withCleaned(store: CleanupStore, spot: string, now: Date): CleanupStore {
  const at = now.toISOString();
  return { ...store, cleaned: { ...store.cleaned, [spot]: at }, answer: { at, cleaned: true } };
}

export function withFine(store: CleanupStore, spot: string, now: Date): CleanupStore {
  return { ...store, fine: { ...store.fine, [spot]: now.toISOString() } };
}

export function withNotToday(store: CleanupStore, now: Date): CleanupStore {
  return { ...store, answer: { at: now.toISOString(), cleaned: false } };
}

function isDue({ answer }: CleanupStore, everyDays: number, today: string): boolean {
  const day = answer && localDayOf(answer.at);
  return !answer || !day || daysBetween(day, today) >= (answer.cleaned ? everyDays : 1);
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function parseTimes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => isTime(entry[1])));
}

function timeOf(times: Record<string, string>, spot: string): number {
  return Object.hasOwn(times, spot) ? Date.parse(times[spot]!) : 0;
}

function mergeTimes(base: Record<string, string>, mine: Record<string, string>, theirs: Record<string, string>): Record<string, string> {
  const at = (times: Record<string, string>, spot: string) => (Object.hasOwn(times, spot) ? times[spot] : undefined);
  return Object.fromEntries([...new Set([...Object.keys(mine), ...Object.keys(theirs)])].flatMap((spot) => {
    const time = changed(at(base, spot), at(mine, spot), at(theirs, spot), (value) => value);
    return time === undefined ? [] : [[spot, time]];
  }));
}

function changed<T>(base: T, mine: T, theirs: T, timeOfValue: (value: T) => string | undefined): T {
  const [was, here, there] = [base, mine, theirs].map(timeOfValue);
  if (there === was) return mine;
  if (here === was) return theirs;
  return Date.parse(there ?? "") > Date.parse(here ?? "") || here === undefined ? theirs : mine;
}
