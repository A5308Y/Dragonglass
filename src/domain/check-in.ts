/**
 * Check-ins: how the person is (mood, feelings, energy, tiredness, stress, hungry / thirsty /
 * restless), asked in one dialog (`CheckInDialog.elm`) wherever it is opened from; the day's health
 * values as they were then; and, in "What to do next?", the time there was and what was chosen or set
 * aside among the suggestions.
 *
 * They are kept in one JSON file (`GTD/check-ins.json`) written by every device through
 * `SyncedJsonFile`, and are meant to be read by other tools too (Life Atlas's timeline). So a
 * check-in stands alone: it copies the health values instead of pointing at a daily note, and
 * the file follows Life Atlas's convention for shared stores (`schema`, `updatedAt`, `deleted`).
 */

import { localDate } from "../utils/date";
import { byKey, mergeKeyed } from "./merge";

export const CHECK_IN_SCHEMA = 1;

/** How many check-ins the store keeps before the oldest are dropped: years of several a day. */
export const CHECK_IN_LIMIT = 10_000;

/** A check-in younger than this still says how the person is when "What to do next?" opens. */
export const RECENT_CHECK_IN_MINUTES = 45;

/** The scales run from 1 to this. */
export const SCALE_MAX = 5;

export const AVAILABLE_TIMES = ["15m", "1h", "2h", "open"] as const;
export type AvailableTime = (typeof AVAILABLE_TIMES)[number];

/** The longest stretch each answer allows, in minutes; open-ended counts as an afternoon. */
export const AVAILABLE_MINUTES: Record<AvailableTime, number> = { "15m": 15, "1h": 60, "2h": 120, open: 240 };

/** The answers on a scale, each of which can be left out. */
export const SCALES = ["energy", "tiredness", "mood", "stress"] as const;
export type Scale = (typeof SCALES)[number];

/** The feelings from the star and the word cloud, as lower-case names, and how strong each ray was, 1 to 10 (a word has no strength). The same two fields as in Life Atlas's moods file. */
export interface Feelings {
  feelings: string[];
  strengths: Record<string, number>;
}

/** How far back `feelingUse` looks: the word cloud follows how life is lately. */
const FEELING_USE_DAYS = 90;

/** How often each feeling was in a recent check-in, for the size of the words in the cloud. */
export function feelingUse(store: CheckInStore, now: Date): Record<string, number> {
  const since = now.getTime() - FEELING_USE_DAYS * 86_400_000;
  const used = new Map<string, number>();
  for (const entry of store.entries) {
    if (entry.deleted || entry.quick || Date.parse(entry.at) < since) continue;
    for (const name of entry.feelings) used.set(name, (used.get(name) ?? 0) + 1);
  }
  return Object.fromEntries(used);
}

/** What the check-in dialog sends: a scale nobody answered is `null`. */
export interface SaidAnswers extends Record<Scale, number | null>, Feelings {
  hungry: boolean;
  thirsty: boolean;
  restless: boolean;
  note: string;
  away: AwayReason[];
}

export interface CheckInAnswers {
  /** 1 (drained) … 5 (full of energy). */
  energy: number;
  /** 1 (wide awake) … 5 (very tired). */
  tiredness: number;
  /** 1 (low) … 5 (good). */
  mood: number;
  /** 1 (calm) … 5 (very tense). */
  stress: number;
  available: AvailableTime;
  hungry: boolean;
  thirsty: boolean;
  restless: boolean;
  /** The Action mode that fits the moment (focused, creative…), one of those in use; empty for any. */
  mode: string;
  /** Where the person is and what is at hand (Home, Laptop…): the Action contexts that are possible now; empty for any. */
  contexts: string[];
  /** Anything else, in the person's words. */
  note: string;
  /** What kept the person away from the system before this check-in (`AWAY_REASONS`), if anything; optional. */
  away: AwayReason[];
}

/**
 * Why one might have avoided the system: each calls for a different fix, so they are recorded to
 * be read later (Life Atlas, the model's picks), not acted on by the rules.
 */
export const AWAY_REASONS = ["trust", "options", "energy", "obligations", "unclear", "known", "leisure"] as const;
export type AwayReason = (typeof AWAY_REASONS)[number];

export const AWAY_REASON_TEXT: Record<AwayReason, string> = {
  trust: "I don't trust the list",
  options: "Too many options",
  energy: "Not enough energy",
  obligations: "I didn't want to be reminded",
  unclear: "Tasks not clear enough",
  known: "I already knew what to do",
  leisure: "I needed time off",
};

/**
 * The day's values Life Atlas writes into the daily note, copied when the check-in was made.
 * Each is left out when the note has none.
 */
export interface DayHealth {
  sleepScore?: number;
  readiness?: number;
  /** Ms. */
  hrv?: number;
  lowestHr?: number;
  /** Minutes asleep last night. */
  sleepMinutes?: number;
  steps?: number;
  /** Local `HH:MM`. */
  lastMeal?: string;
  lastCaffeine?: string;
  /** Minutes spent outside today, and those in daylight. */
  outsideMinutes?: number;
  daylightOutsideMinutes?: number;
  kcal?: number;
}

export const HEALTH_KEYS = [
  "sleepScore", "readiness", "hrv", "lowestHr", "sleepMinutes", "steps", "lastMeal", "lastCaffeine",
  "outsideMinutes", "daylightOutsideMinutes", "kcal",
] as const satisfies readonly (keyof DayHealth)[];

const CLOCK_KEYS: ReadonlySet<keyof DayHealth> = new Set(["lastMeal", "lastCaffeine"]);

/** The daily-note property Life Atlas writes each value to. */
export const HEALTH_PROPERTIES: Record<keyof DayHealth, string> = {
  sleepScore: "oura_sleep_score",
  readiness: "oura_readiness",
  hrv: "oura_hrv",
  lowestHr: "oura_lowest_hr",
  sleepMinutes: "oura_sleep_total",
  steps: "oura_steps",
  lastMeal: "atlas_last_meal",
  lastCaffeine: "atlas_last_caffeine",
  outsideMinutes: "atlas_outside",
  daylightOutsideMinutes: "atlas_daylight_outside",
  kcal: "atlas_kcal",
};

/** The health values in a daily note's properties; a missing or unreadable one is left out, never guessed. */
export function healthFromProperties(frontmatter: Record<string, unknown> | undefined): DayHealth {
  if (!frontmatter) return {};
  const raw: Record<string, unknown> = {};
  for (const key of HEALTH_KEYS) {
    const value = frontmatter[HEALTH_PROPERTIES[key]];
    raw[key] = CLOCK_KEYS.has(key) || typeof value !== "string" || !value.trim() ? value : Number(value);
  }
  return cleanHealth(raw);
}

/** A suggestion as remembered: enough to read later without the vault as it was. */
export interface CheckInPick {
  /** The bucket it came from (`actions`, `body`, `lists`…), or `wildcard`. */
  bucket: string;
  /** What it points at: an Action id, a note path, a fixed key like `walk`; empty for a wildcard. */
  ref: string;
  title: string;
}

export interface CheckInChoice extends CheckInPick {
  /** ISO timestamp. */
  at: string;
}

export interface CheckIn extends CheckInAnswers, Feelings {
  /** A ULID. */
  id: string;
  /** ISO timestamp of the survey. */
  at: string;
  health: DayHealth;
  /**
   * A quick look: only energy and time were given (the view's opening screen); the other answers
   * are carried over from the check-in before, or the middle. Left out when the survey was filled in.
   * Recorded only once something was chosen or set aside.
   */
  quick?: true;
  /** Made for its own sake, outside "What to do next?", so no suggestions followed. */
  moment?: true;
  /** The scales nobody answered: their values are carried over or the middle, for the rules only, and say nothing about the person. */
  unsaid?: Scale[];
  /** Whether a model ordered the suggestions, or only the rules did. */
  rankedBy: "model" | "rules";
  chosen: CheckInChoice | null;
  dismissed: CheckInPick[];
  /** Actions finished from the suggestions, oldest first; choosing the next thing replaces `chosen`, not these. */
  finished: CheckInChoice[];
  /** ISO timestamp of the last change; of two devices' copies the later one wins. */
  updatedAt: string;
  deleted: boolean;
}

export interface CheckInStore {
  schema: number;
  /** Newest first. */
  entries: CheckIn[];
}

export function emptyCheckInStore(): CheckInStore {
  return { schema: CHECK_IN_SCHEMA, entries: [] };
}

export function defaultAnswers(): CheckInAnswers {
  return { energy: 3, tiredness: 3, mood: 3, stress: 3, available: "1h", hungry: false, thirsty: false, restless: false, mode: "", contexts: [], note: "", away: [] };
}

/** What a check-in has beyond its answers. */
export type CheckInExtras = Partial<Pick<CheckIn, "quick" | "moment" | "unsaid" | "feelings" | "strengths">>;

/**
 * The answers the rules work with, from what was said: a scale left out keeps `base`'s value, but energy
 * and tiredness speak for each other. The time, mode and contexts are `base`'s.
 */
export function completeAnswers(said: SaidAnswers, base: CheckInAnswers): CheckInAnswers {
  return cleanAnswers({
    ...base,
    energy: said.energy ?? (said.tiredness === null ? base.energy : 6 - said.tiredness),
    tiredness: said.tiredness ?? (said.energy === null ? base.tiredness : 6 - said.energy),
    mood: said.mood ?? base.mood,
    stress: said.stress ?? base.stress,
    hungry: said.hungry,
    thirsty: said.thirsty,
    restless: said.restless,
    note: said.note,
    away: said.away,
  });
}

/** What a check-in keeps of what was said beside the answers. */
export function saidExtras(said: SaidAnswers): CheckInExtras {
  return { unsaid: SCALES.filter((scale) => said[scale] === null), feelings: said.feelings, strengths: said.strengths };
}

/** The value of a scale if the person gave it, else `null`. */
export function saidScale(entry: Pick<CheckIn, Scale | "unsaid">, scale: Scale): number | null {
  return entry.unsaid?.includes(scale) ? null : entry[scale];
}

/** Whether the person said how much energy they have, by either scale. */
export function saysEnergy(entry: Pick<CheckIn, "unsaid">): boolean {
  return !(entry.unsaid?.includes("energy") && entry.unsaid.includes("tiredness"));
}

/** A new check-in, by default from the dialog in "What to do next?". */
export function newCheckIn(id: string, answers: CheckInAnswers, health: DayHealth, now: Date, extras: CheckInExtras = {}): CheckIn {
  const at = now.toISOString();
  return {
    ...cleanAnswers(answers),
    id,
    at,
    health: cleanHealth(health),
    ...cleanExtras(extras),
    rankedBy: "rules",
    chosen: null,
    dismissed: [],
    finished: [],
    updatedAt: at,
    deleted: false,
  };
}

export type EnergyNeed = "low" | "normal" | "high";

/** How much the person has in them now: energy, less for tiredness, 1 to 5. */
export function capacity(answers: Pick<CheckInAnswers, "energy" | "tiredness">): number {
  return (answers.energy + (6 - answers.tiredness)) / 2;
}

export function capacityLevel(answers: Pick<CheckInAnswers, "energy" | "tiredness">): EnergyNeed {
  const value = capacity(answers);
  return value <= 2.25 ? "low" : value >= 3.75 ? "high" : "normal";
}

/** Energy and tiredness for a quick look's energy level, so `capacityLevel` reads it back as given. */
export const QUICK_ENERGY: Record<EnergyNeed, Pick<CheckInAnswers, "energy" | "tiredness">> = {
  low: { energy: 2, tiredness: 4 },
  normal: { energy: 3, tiredness: 3 },
  high: { energy: 4, tiredness: 2 },
};

/**
 * The sleep score of a poor night, when the view should open on low energy for it, or `null`. Only a
 * guess until the person says how they are: any check-in today with more energy than low ends it for the
 * day. `below` is the score a night counts as poor under; 0 never guesses.
 */
export function poorNight(health: DayHealth, below: number, store: CheckInStore, now: Date): number | null {
  const score = health.sleepScore;
  if (score === undefined || score >= below) return null;
  const today = localDate(now);
  const saidOtherwise = store.entries.some((entry) =>
    !entry.deleted && saysEnergy(entry) && localDate(new Date(entry.at)) === today && capacityLevel(entry) !== "low");
  return saidOtherwise ? null : score;
}

export function addCheckIn(store: CheckInStore, checkIn: CheckIn): CheckInStore {
  return { ...store, entries: sortEntries([checkIn, ...store.entries.filter((entry) => entry.id !== checkIn.id)]).slice(0, CHECK_IN_LIMIT) };
}

export function findCheckIn(store: CheckInStore, id: string): CheckIn | undefined {
  return store.entries.find((entry) => entry.id === id && !entry.deleted);
}

/** The newest check-in that isn't deleted. */
export function latestCheckIn(store: CheckInStore): CheckIn | undefined {
  return store.entries.find((entry) => !entry.deleted);
}

/** When the person last said how they are on this local day; a quick look says nothing. */
export function checkedInAt(store: CheckInStore, today: string): Date | null {
  const latest = store.entries.find((entry) => !entry.deleted && !entry.quick);
  const at = latest && new Date(latest.at);
  return at && localDate(at) === today ? at : null;
}

/** The last check-in, if it is recent enough to offer again. */
export function recentCheckIn(store: CheckInStore, now: Date): CheckIn | undefined {
  const latest = latestCheckIn(store);
  if (!latest) return undefined;
  const age = now.getTime() - Date.parse(latest.at);
  return age >= 0 && age < RECENT_CHECK_IN_MINUTES * 60_000 ? latest : undefined;
}

/** Records what was chosen; choosing again replaces it. */
export function chooseInCheckIn(store: CheckInStore, id: string, pick: CheckInPick, now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) => ({ ...entry, chosen: { ...pick, at: now.toISOString() } }));
}

/** Records a suggestion set aside ("Not now"); once per suggestion. */
export function dismissInCheckIn(store: CheckInStore, id: string, pick: CheckInPick, now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) =>
    entry.dismissed.some((other) => samePick(other, pick)) ? entry : { ...entry, dismissed: [...entry.dismissed, pick] });
}

/** Records an Action finished from the suggestions; once per Action. */
export function finishInCheckIn(store: CheckInStore, id: string, pick: CheckInPick, now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) =>
    entry.finished.some((other) => samePick(other, pick)) ? entry : { ...entry, finished: [...entry.finished, { ...pick, at: now.toISOString() }] });
}

/** Takes a finished Action back out (Undo). */
export function unfinishInCheckIn(store: CheckInStore, id: string, pick: CheckInPick, now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) => ({ ...entry, finished: entry.finished.filter((other) => !samePick(other, pick)) }));
}

/** How long an Action started here is still the one on screen when the view opens again. */
export const STARTED_HOURS = 4;

/** Buckets whose suggestions are Actions, which are started and finished in the view itself. */
export const ACTION_BUCKETS: ReadonlySet<string> = new Set(["actions", "reading"]);

/**
 * The last check-in, if an Action started from it a while ago is still to do: the view goes on with
 * it, so the Action can be ticked off after the app was closed meanwhile.
 */
export function startedCheckIn(store: CheckInStore, now: Date, isOpen: (actionId: string) => boolean): CheckIn | undefined {
  // A check-in made for its own sake meanwhile doesn't end what is being done.
  const latest = store.entries.find((entry) => !entry.deleted && !entry.moment);
  const chosen = latest?.chosen;
  if (!latest || !chosen || !ACTION_BUCKETS.has(chosen.bucket)) return undefined;
  const age = now.getTime() - Date.parse(chosen.at);
  if (age < 0 || age >= STARTED_HOURS * 3_600_000) return undefined;
  return latest.dismissed.some((pick) => samePick(pick, chosen)) || !isOpen(chosen.ref) ? undefined : latest;
}

/** Takes a check-in back. The words and feelings go; the entry stays as a tombstone, so no device brings it back. */
export function removeCheckIn(store: CheckInStore, id: string, now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) => ({ ...entry, note: "", feelings: [], strengths: {}, deleted: true }));
}

export function setRankedBy(store: CheckInStore, id: string, rankedBy: CheckIn["rankedBy"], now: Date): CheckInStore {
  return updateCheckIn(store, id, now, (entry) => ({ ...entry, rankedBy }));
}

/**
 * Merges this device's copy with the file's (see `src/domain/merge.ts`). A check-in changed on
 * both sides keeps the copy changed last; a deleted one stays as a tombstone, so it isn't
 * brought back by a device that still has it. A device with a build from before the feelings writes
 * the entries back without them, but with the same `updatedAt`: those keep ours.
 */
export function mergeCheckInStores(base: CheckInStore, mine: CheckInStore, theirs: CheckInStore): CheckInStore {
  const id = (entry: CheckIn) => entry.id;
  const known = byKey(mine.entries, id);
  const entries = [...mergeKeyed(byKey(base.entries, id), byKey(mine.entries, id), byKey(theirs.entries, id), (_original, ours, other) =>
    ours.updatedAt >= other.updatedAt ? ours : other).values()].map((entry) => {
    const ours = known.get(entry.id);
    return ours && ours.updatedAt === entry.updatedAt && ours.feelings.length > entry.feelings.length ? ours : entry;
  });
  return { schema: CHECK_IN_SCHEMA, entries: sortEntries(entries).slice(0, CHECK_IN_LIMIT) };
}

/** Reads a store file without trusting it: malformed check-ins are dropped, not fatal. */
export function parseCheckInStore(raw: unknown): CheckInStore {
  if (!isRecord(raw)) return emptyCheckInStore();
  const entries = Array.isArray(raw.entries) ? raw.entries.flatMap(parseCheckIn) : [];
  return { schema: CHECK_IN_SCHEMA, entries: sortEntries(entries).slice(0, CHECK_IN_LIMIT) };
}

function parseCheckIn(raw: unknown): CheckIn[] {
  if (!isRecord(raw)) return [];
  const id = text(raw.id);
  const at = text(raw.at);
  if (!id || Number.isNaN(Date.parse(at))) return [];
  const answers = cleanAnswers({
    energy: Number(raw.energy),
    tiredness: Number(raw.tiredness),
    mood: Number(raw.mood),
    stress: Number(raw.stress),
    available: raw.available as AvailableTime,
    hungry: raw.hungry === true,
    thirsty: raw.thirsty === true,
    restless: raw.restless === true,
    mode: text(raw.mode),
    contexts: Array.isArray(raw.contexts) ? raw.contexts : [],
    note: text(raw.note),
    away: Array.isArray(raw.away) ? raw.away as AwayReason[] : [],
  });
  const updatedAt = Number.isNaN(Date.parse(text(raw.updatedAt))) ? at : text(raw.updatedAt);
  return [{
    ...answers,
    id,
    at,
    health: cleanHealth(isRecord(raw.health) ? raw.health as DayHealth : {}),
    ...cleanExtras(raw),
    rankedBy: raw.rankedBy === "model" ? "model" : "rules",
    chosen: parseChoice(raw.chosen),
    dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.flatMap((pick) => parsePick(pick) ?? []) : [],
    finished: Array.isArray(raw.finished) ? raw.finished.flatMap((pick) => parseChoice(pick) ?? []) : [],
    updatedAt,
    deleted: raw.deleted === true,
  }];
}

/** What a check-in has beyond its answers, without trusting it. A flag that isn't set is left out of the file. */
function cleanExtras(raw: Record<string, unknown> | CheckInExtras): Pick<CheckIn, "quick" | "moment" | "unsaid" | "feelings" | "strengths"> {
  const names = Array.isArray(raw.feelings) ? raw.feelings.flatMap((name) => typeof name === "string" && name.trim() ? [name.trim().toLowerCase().slice(0, 100)] : []) : [];
  const feelings = [...new Set(names)].slice(0, 30);
  const given = isRecord(raw.strengths) ? raw.strengths : {};
  const unsaid = Array.isArray(raw.unsaid) ? SCALES.filter((scale) => (raw.unsaid as unknown[]).includes(scale)) : [];
  return {
    ...(raw.quick === true ? { quick: true as const } : {}),
    ...(raw.moment === true ? { moment: true as const } : {}),
    ...(unsaid.length ? { unsaid } : {}),
    feelings,
    strengths: Object.fromEntries(feelings.flatMap((name) => {
      const strength = Number(given[name]);
      return Number.isInteger(strength) && strength >= 1 && strength <= 10 ? [[name, strength]] : [];
    })),
  };
}

function parsePick(raw: unknown): CheckInPick | null {
  if (!isRecord(raw) || !text(raw.bucket) || !text(raw.title)) return null;
  return { bucket: text(raw.bucket), ref: text(raw.ref), title: text(raw.title) };
}

function parseChoice(raw: unknown): CheckInChoice | null {
  const pick = parsePick(raw);
  const at = isRecord(raw) ? text(raw.at) : "";
  return pick && !Number.isNaN(Date.parse(at)) ? { ...pick, at } : null;
}

/** Answers within their ranges: a scale off the end is clamped, a missing one is the middle. */
export function cleanAnswers(answers: CheckInAnswers): CheckInAnswers {
  return {
    energy: scale(answers.energy),
    tiredness: scale(answers.tiredness),
    mood: scale(answers.mood),
    stress: scale(answers.stress),
    available: (AVAILABLE_TIMES as readonly string[]).includes(answers.available) ? answers.available : "1h",
    hungry: answers.hungry === true,
    thirsty: answers.thirsty === true,
    restless: answers.restless === true,
    mode: typeof answers.mode === "string" ? answers.mode.trim().slice(0, 100) : "",
    // Older check-ins have none.
    contexts: Array.isArray(answers.contexts)
      ? [...new Set(answers.contexts.flatMap((context) => typeof context === "string" && context.trim() ? [context.trim().slice(0, 100)] : []))].slice(0, 30)
      : [],
    note: typeof answers.note === "string" ? answers.note.trim().slice(0, 2_000) : "",
    // Known reasons only, once each, in their fixed order; older check-ins have none.
    away: Array.isArray(answers.away) ? AWAY_REASONS.filter((reason) => answers.away.includes(reason)) : [],
  };
}

/** Only the known values, numbers as numbers and times as `HH:MM`. */
export function cleanHealth(raw: Record<string, unknown> | DayHealth): DayHealth {
  const source = raw as Record<string, unknown>;
  const health: DayHealth = {};
  for (const key of HEALTH_KEYS) {
    const value = source[key];
    if (CLOCK_KEYS.has(key)) {
      if (typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value.trim())) (health as Record<string, unknown>)[key] = value.trim().padStart(5, "0");
    } else if (typeof value === "number" && Number.isFinite(value)) {
      (health as Record<string, unknown>)[key] = value;
    }
  }
  return health;
}

function updateCheckIn(store: CheckInStore, id: string, now: Date, change: (entry: CheckIn) => CheckIn): CheckInStore {
  const entry = findCheckIn(store, id);
  if (!entry) throw new Error("This check-in no longer exists.");
  const next = change(entry);
  if (next === entry) return store;
  const stamped = { ...next, updatedAt: now.toISOString() };
  return { ...store, entries: store.entries.map((other) => (other.id === id ? stamped : other)) };
}

function samePick(left: CheckInPick, right: CheckInPick): boolean {
  return left.bucket === right.bucket && left.ref === right.ref && left.title === right.title;
}

function scale(value: number): number {
  return Number.isFinite(value) ? Math.min(SCALE_MAX, Math.max(1, Math.round(value))) : 3;
}

function sortEntries(entries: CheckIn[]): CheckIn[] {
  return entries.sort((left, right) => right.at.localeCompare(left.at) || right.id.localeCompare(left.id));
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
