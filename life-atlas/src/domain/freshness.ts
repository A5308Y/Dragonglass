/**
 * When to import by itself, and what to say about how fresh the data is. Pure rules; the
 * plugin keeps the state per device, since each device imports for itself.
 */

export type Source = "oura" | "weather" | "calendar";

export interface Freshness {
  /** When each source last came in whole, in epoch ms. */
  at: Partial<Record<Source, number>>;
  /** The latest day whose sleep score an import brought ("YYYY-MM-DD"). */
  night: string | null;
  /** When the last import ended, whether it worked or not. */
  triedAt: number | null;
  /** What failed in the last import, and how many in a row had a failure. */
  failed: Source[];
  failures: number;
  /** Why the first of them failed, in words; missing in what an earlier version saved. */
  why?: string;
}

export const NEVER_IMPORTED: Freshness = { at: {}, night: null, triedAt: null, failed: [], failures: 0 };

const MINUTE = 60_000;
const HOURLY = 60 * MINUTE;
/** How long to wait after the first, second… failed import in a row; the last one from then on. */
const RETRY = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOURLY];
/** While last night is missing, from when to when it is asked for more often than hourly. */
const MORNING = { from: 4, to: 12 };
const NIGHT_MISSING = 15 * MINUTE;
/** Coming back to Obsidian imports, unless the last import is younger than this. */
const ON_RETURN = 10 * MINUTE;
const ON_RETURN_FAILED = MINUTE;

/** The state after an import that ended at `now`: what came in, and what failed. */
export function imported(
  before: Freshness,
  result: { ok: Source[]; failed: Source[]; night: string | null; why?: string },
  now: number,
): Freshness {
  return {
    at: { ...before.at, ...Object.fromEntries(result.ok.map((source) => [source, now])) },
    night: result.night !== null && (before.night === null || result.night > before.night) ? result.night : before.night,
    triedAt: now,
    failed: result.failed,
    failures: result.failed.length ? before.failures + 1 : 0,
    ...(result.failed.length && result.why ? { why: result.why } : {}),
  };
}

/** When the next import is due: hourly, sooner after a failure or while last night is missing in the morning. */
export function nextImport(state: Freshness, now: Date): number {
  // Never tried, or the clock was set back.
  if (state.triedAt === null || state.triedAt > now.getTime()) return now.getTime();
  const waits = [HOURLY];
  if (state.failures > 0) waits.push(RETRY[Math.min(state.failures, RETRY.length) - 1]!);
  if (nightMissing(state, now) && now.getHours() < MORNING.to) waits.push(NIGHT_MISSING);
  return state.triedAt + Math.min(...waits);
}

/** Whether to import now that the person came back to Obsidian, or the network did. */
export function dueOnReturn(state: Freshness, now: Date): boolean {
  const age = state.triedAt === null ? Infinity : now.getTime() - state.triedAt;
  return age < 0 || age >= (state.failures > 0 ? ON_RETURN_FAILED : ON_RETURN);
}

/** The night counts as missing only from the early morning on: before that, it may not have happened yet. */
function nightMissing(state: Freshness, now: Date): boolean {
  return state.night !== dayOf(now) && now.getHours() >= MORNING.from;
}

export interface FreshnessLine {
  text: string;
  problem: boolean;
}

/**
 * "Oura 08:10, last night included · Calendar 08:10", with what failed after it. Null where
 * nothing was ever imported, such as on a device without an Oura connection.
 */
export function freshnessLine(
  state: Freshness,
  { connected, automatic, calendar }: { connected: boolean; automatic: boolean; calendar: boolean },
  now: Date,
): FreshnessLine | null {
  const { at } = state;
  if (at.oura === undefined && !(connected && state.failures > 0)) return null;
  const parts = [`Oura ${at.oura === undefined ? "not imported yet" : `${when(at.oura, now)}${nightText(state, now)}`}`];
  if (calendar && at.calendar !== undefined) parts.push(`Calendar ${when(at.calendar, now)}`);
  if (!connected) {
    parts.push("Oura is no longer connected, connect again in the settings");
  } else if (state.failures > 0 && state.triedAt !== null) {
    const next = automatic ? `, next try ${when(Math.max(nextImport(state, now), now.getTime()), now)}` : "";
    parts.push(`${failedText(state.failed)} failed ${when(state.triedAt, now)}${state.why ? ` (${state.why.replace(/\.$/, "")})` : ""}${next}`);
  }
  return { text: parts.join(" · "), problem: !connected || state.failures > 0 };
}

const NAMES: Record<Source, string> = { oura: "Oura", weather: "weather", calendar: "calendar" };

function failedText(failed: Source[]): string {
  const names = failed.map((source) => NAMES[source]).join(" and ");
  return names.charAt(0).toUpperCase() + names.slice(1);
}

function nightText(state: Freshness, now: Date): string {
  if (state.night === dayOf(now)) return ", last night included";
  return nightMissing(state, now) ? ", last night not in yet" : "";
}

/** "08:10" today, else with the day: "yesterday 22:14", "20 Dec 22:14". */
function when(ms: number, now: Date): string {
  const date = new Date(ms);
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (dayOf(date) === dayOf(now)) return clock;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayOf(date) === dayOf(yesterday)) return `yesterday ${clock}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${clock}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const two = (n: number) => String(n).padStart(2, "0");

function dayOf(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
