/**
 * Sittings: a fixed stretch of focus on one Project, one checklist run or
 * the Actions in focus (across Projects),
 * with an intention set before it starts and a short reflection after it ends.
 *
 * The log is one JSON file in the vault, like the Feeds and Mail stores, so it
 * travels with vault sync. It is also the source a time-tracking integration will
 * read from: every finished session has a stable id, exact start and end times,
 * the seconds actually focused, and an `external` map where a sync records what it
 * has already sent. `toTimeEntry` is the one neutral shape such a sync consumes.
 */

import { byKey, mergeKeyed, same } from "./merge";
import { displayDate, localDate } from "../utils/date";

export const SITTING_STORE_VERSION = 1;

/** How many finished sessions the log keeps before the oldest are dropped. */
export const SESSION_LIMIT = 5_000;

/** The title a session on the Actions in focus is filed under, in place of a Project's. */
export const FOCUS_SESSION_TITLE = "Actions in focus";

export type SittingOutcome = "achieved" | "partly" | "missed";

export const SITTING_OUTCOMES: readonly SittingOutcome[] = ["achieved", "partly", "missed"];

/** What a sync to an external time tracker remembers about one session. */
export interface ExternalLink {
  /** The entry's id in the external system. */
  id: string;
  /** When the entry was last written there, as an ISO timestamp. */
  syncedAt: string;
}

/** The checklist run a session is spent on, instead of a Project. */
export interface SittingChecklist {
  runId: string;
  /** The checklist note's path when the session started. */
  path: string;
}

interface SessionBasis {
  /** A ULID: the stable key an external time tracker reconciles against. */
  id: string;
  /** Empty for a session on a checklist run or on the Actions in focus. */
  projectId: string;
  /**
   * The Project's title and breadcrumb when the session started, so history survives
   * renames and deletes. A checklist session has the checklist's title and no breadcrumb.
   */
  projectTitle: string;
  projectPath: string;
  /** Set when the session is spent on a checklist run; checklists aren't Projects. */
  checklist?: SittingChecklist;
  /**
   * Set when the session is spent on the Actions in focus (`focus: true`), which can belong
   * to any Project: there is no Project, and `focusActionIds` are the ones picked among them.
   */
  inFocus?: true;
  intention: string;
  /** The Actions picked to work on, if any. */
  focusActionIds: string[];
  /** The Actions marked done during the session. */
  completedActionIds: string[];
  plannedMinutes: number;
  /** ISO timestamp. */
  startedAt: string;
}

export interface ActiveSitting extends SessionBasis {
  /** When the current running stretch began, or `null` while paused. */
  resumedAt: string | null;
  /** Seconds focused before the current running stretch. */
  focusedBefore: number;
  /**
   * Thoughts written down while the session runs. The view offers them as the reflection when
   * the session ends; the filed session keeps only that reflection.
   */
  notes: string;
}

export interface SittingSession extends SessionBasis {
  /** ISO timestamp. */
  endedAt: string;
  /** Seconds actually focused, pauses excluded, never more than planned. */
  focusedSeconds: number;
  /** Whether the full planned time was focused, or the session was finished early. */
  status: "completed" | "stopped";
  outcome: SittingOutcome | null;
  reflection: string;
  /** Keyed by integration, e.g. `toggl`. Empty until something syncs the session. */
  external: Record<string, ExternalLink>;
  /** Logged afterwards rather than timed (`logPastSitting`); never sent to a time tracker. */
  manual?: true;
}

export interface SittingStore {
  version: number;
  active: ActiveSitting | null;
  /** Newest first. */
  sessions: SittingSession[];
}

export interface SittingStart {
  id: string;
  projectId: string;
  projectTitle: string;
  projectPath: string;
  checklist?: SittingChecklist;
  inFocus?: true;
  intention: string;
  focusActionIds: string[];
  plannedMinutes: number;
}

/** A session on a Project that was not timed, entered afterwards. */
export interface PastSitting {
  id: string;
  projectId: string;
  projectTitle: string;
  projectPath: string;
  intention: string;
  startedAt: Date;
  minutes: number;
  outcome: SittingOutcome | null;
  reflection: string;
}

export interface SittingWrapUp {
  outcome: SittingOutcome | null;
  reflection: string;
}

/** A neutral time entry: what a time-tracking integration sends for one session. */
export interface TimeEntry {
  /** The session id, stable across re-syncs. */
  key: string;
  start: string;
  end: string;
  durationSeconds: number;
  project: string;
  description: string;
  tags: string[];
}

export function emptySittingStore(): SittingStore {
  return { version: SITTING_STORE_VERSION, active: null, sessions: [] };
}

export function startSitting(store: SittingStore, start: SittingStart, now: Date): SittingStore {
  if (store.active) throw new Error("A Sitting is already running.");
  if (!start.projectId && !start.checklist && !start.inFocus) throw new Error("Choose a Project, a checklist or the Actions in focus first.");
  if (!start.intention.trim()) throw new Error("Set an intention before starting.");
  if (!Number.isInteger(start.plannedMinutes) || start.plannedMinutes < 1 || start.plannedMinutes > 180) {
    throw new Error("A Sitting lasts between 1 and 180 minutes.");
  }
  const startedAt = now.toISOString();
  return {
    ...store,
    active: {
      ...start,
      intention: start.intention.trim(),
      focusActionIds: unique(start.focusActionIds),
      completedActionIds: [],
      startedAt,
      resumedAt: startedAt,
      focusedBefore: 0,
      notes: "",
    },
  };
}

/** Seconds focused so far, pauses excluded, capped at the planned length. */
export function focusedSeconds(active: ActiveSitting, now: Date): number {
  const running = active.resumedAt ? Math.max(0, (now.getTime() - Date.parse(active.resumedAt)) / 1000) : 0;
  return Math.min(active.plannedMinutes * 60, Math.floor(active.focusedBefore + running));
}

export function remainingSeconds(active: ActiveSitting, now: Date): number {
  return active.plannedMinutes * 60 - focusedSeconds(active, now);
}

/** When the running session reaches its planned length, or `null` while paused. */
export function endsAt(active: ActiveSitting, now: Date): Date | null {
  if (!active.resumedAt) return null;
  return new Date(now.getTime() + remainingSeconds(active, now) * 1000);
}

export function pauseSitting(store: SittingStore, now: Date): SittingStore {
  const active = store.active;
  if (!active?.resumedAt) return store;
  return { ...store, active: { ...active, focusedBefore: focusedSeconds(active, now), resumedAt: null } };
}

export function resumeSitting(store: SittingStore, now: Date): SittingStore {
  const active = store.active;
  if (!active || active.resumedAt || remainingSeconds(active, now) <= 0) return store;
  return { ...store, active: { ...active, resumedAt: now.toISOString() } };
}

/** Replaces the running session's notes, as typed; nothing while no session runs. */
export function setSittingNotes(store: SittingStore, notes: string): SittingStore {
  const active = store.active;
  if (!active || active.notes === notes) return store;
  return { ...store, active: { ...active, notes } };
}

export function recordCompletedAction(store: SittingStore, actionId: string): SittingStore {
  const active = store.active;
  if (!active) return store;
  return { ...store, active: { ...active, completedActionIds: unique([...active.completedActionIds, actionId]) } };
}

/** Ends the active session and files it in the log, newest first. */
export function finishSitting(store: SittingStore, wrapUp: SittingWrapUp, now: Date): SittingStore {
  const active = store.active;
  if (!active) throw new Error("No Sitting is running.");
  const focused = focusedSeconds(active, now);
  const { resumedAt: _resumedAt, focusedBefore: _focusedBefore, notes: _notes, ...basis } = active;
  const session: SittingSession = {
    ...basis,
    endedAt: now.toISOString(),
    focusedSeconds: focused,
    status: focused >= active.plannedMinutes * 60 ? "completed" : "stopped",
    outcome: wrapUp.outcome,
    reflection: wrapUp.reflection.trim(),
    external: {},
  };
  return { ...store, active: null, sessions: [session, ...store.sessions].slice(0, SESSION_LIMIT) };
}

/**
 * Files a session that happened without the timer, as if it had run its full length. It must
 * be over by `now` and may not overlap a session in the log or the one running now, so the
 * totals never count the same minutes twice.
 */
export function logPastSitting(store: SittingStore, past: PastSitting, now: Date): SittingStore {
  if (!past.projectId) throw new Error("Choose a Project first.");
  if (!past.intention.trim()) throw new Error("Describe what the Sitting was for.");
  if (!Number.isInteger(past.minutes) || past.minutes < 1 || past.minutes > 180) {
    throw new Error("A Sitting lasts between 1 and 180 minutes.");
  }
  const start = past.startedAt.getTime();
  if (Number.isNaN(start)) throw new Error("Choose a valid date and start time.");
  const end = start + past.minutes * 60_000;
  if (end > now.getTime()) throw new Error("A logged Sitting has to be over already.");
  const clash = store.sessions.find((session) => Date.parse(session.startedAt) < end && Date.parse(session.endedAt) > start);
  if (clash) {
    throw new Error(`It overlaps “${clash.intention}” (${displayDate(localDate(new Date(clash.startedAt)))}, ${clock(clash.startedAt)}–${clock(clash.endedAt)}).`);
  }
  if (store.active && Date.parse(store.active.startedAt) < end) throw new Error("It overlaps the Sitting running now.");
  const session: SittingSession = {
    id: past.id,
    projectId: past.projectId,
    projectTitle: past.projectTitle,
    projectPath: past.projectPath,
    intention: past.intention.trim(),
    focusActionIds: [],
    completedActionIds: [],
    plannedMinutes: past.minutes,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(end).toISOString(),
    focusedSeconds: past.minutes * 60,
    status: "completed",
    outcome: past.outcome,
    reflection: past.reflection.trim(),
    external: {},
    manual: true,
  };
  const sessions = [session, ...store.sessions].sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  return { ...store, sessions: sessions.slice(0, SESSION_LIMIT) };
}

export function discardSitting(store: SittingStore): SittingStore {
  return { ...store, active: null };
}

/** Puts a discarded session back, as Undo does. A session started since wins. */
export function restoreSitting(store: SittingStore, active: ActiveSitting): SittingStore {
  return store.active ? store : { ...store, active };
}

/**
 * Merges this device's copy of the log with the file's (see `src/domain/merge.ts`).
 * Sessions filed on either device are kept, with the time-tracking links of both; the
 * running session is whichever device changed it last, and none once it has been filed.
 */
export function mergeSittingStores(base: SittingStore, mine: SittingStore, theirs: SittingStore): SittingStore {
  const id = (session: SittingSession) => session.id;
  const sessions = [...mergeKeyed(byKey(base.sessions, id), byKey(mine.sessions, id), byKey(theirs.sessions, id), (_base, ours, other) => ({
    ...ours,
    external: mergeExternal(ours.external, other.external),
  })).values()]
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .slice(0, SESSION_LIMIT);
  const active = same(mine.active, base.active) ? theirs.active : mine.active;
  const filed = active !== null && sessions.some((session) => session.id === active.id);
  return { version: SITTING_STORE_VERSION, active: filed ? null : active, sessions };
}

function mergeExternal(mine: Record<string, ExternalLink>, theirs: Record<string, ExternalLink>): Record<string, ExternalLink> {
  const merged = { ...theirs };
  for (const [integration, link] of Object.entries(mine)) {
    const other = merged[integration];
    if (!other || link.syncedAt >= other.syncedAt) merged[integration] = link;
  }
  return merged;
}

export function toTimeEntry(session: SittingSession): TimeEntry {
  return {
    key: session.id,
    start: session.startedAt,
    end: session.endedAt,
    durationSeconds: session.focusedSeconds,
    project: session.projectPath || session.projectTitle,
    description: session.intention,
    tags: ["sitting", session.status],
  };
}

/** Reads a store file without trusting it: malformed sessions are dropped, not fatal. */
export function parseSittingStore(raw: unknown): SittingStore {
  if (!isRecord(raw)) return emptySittingStore();
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.flatMap(parseSession) : [];
  sessions.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  return {
    version: SITTING_STORE_VERSION,
    active: parseActive(raw.active),
    sessions: sessions.slice(0, SESSION_LIMIT),
  };
}

function parseBasis(raw: Record<string, unknown>): SessionBasis | null {
  const id = text(raw.id);
  const projectId = text(raw.projectId);
  const startedAt = text(raw.startedAt);
  const plannedMinutes = Number(raw.plannedMinutes);
  const checklist = isRecord(raw.checklist) && text(raw.checklist.runId)
    ? { runId: text(raw.checklist.runId), path: text(raw.checklist.path) }
    : undefined;
  const inFocus = raw.inFocus === true;
  if (!id || (!projectId && !checklist && !inFocus) || Number.isNaN(Date.parse(startedAt)) || !Number.isInteger(plannedMinutes) || plannedMinutes < 1) {
    return null;
  }
  return {
    id,
    projectId,
    projectTitle: text(raw.projectTitle),
    projectPath: text(raw.projectPath),
    intention: text(raw.intention),
    focusActionIds: strings(raw.focusActionIds),
    completedActionIds: strings(raw.completedActionIds),
    plannedMinutes,
    startedAt,
    ...(checklist ? { checklist } : {}),
    ...(inFocus ? { inFocus: true as const } : {}),
  };
}

function parseActive(raw: unknown): ActiveSitting | null {
  if (!isRecord(raw)) return null;
  const basis = parseBasis(raw);
  if (!basis) return null;
  const resumedAt = typeof raw.resumedAt === "string" && !Number.isNaN(Date.parse(raw.resumedAt)) ? raw.resumedAt : null;
  const focusedBefore = Number(raw.focusedBefore);
  return { ...basis, resumedAt, focusedBefore: Number.isFinite(focusedBefore) && focusedBefore > 0 ? focusedBefore : 0, notes: text(raw.notes) };
}

function parseSession(raw: unknown): SittingSession[] {
  if (!isRecord(raw)) return [];
  const basis = parseBasis(raw);
  const endedAt = text(raw.endedAt);
  const focused = Number(raw.focusedSeconds);
  if (!basis || Number.isNaN(Date.parse(endedAt)) || !Number.isFinite(focused) || focused < 0) return [];
  const external: Record<string, ExternalLink> = {};
  if (isRecord(raw.external)) {
    for (const [integration, link] of Object.entries(raw.external)) {
      if (isRecord(link) && text(link.id)) external[integration] = { id: text(link.id), syncedAt: text(link.syncedAt) };
    }
  }
  return [{
    ...basis,
    endedAt,
    focusedSeconds: Math.floor(focused),
    status: raw.status === "stopped" ? "stopped" : "completed",
    outcome: SITTING_OUTCOMES.includes(raw.outcome as SittingOutcome) ? raw.outcome as SittingOutcome : null,
    reflection: text(raw.reflection),
    external,
    ...(raw.manual === true ? { manual: true as const } : {}),
  }];
}

/** Local wall-clock time, e.g. `14:05`. */
function clock(timestamp: string): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? unique(value.filter((item): item is string => typeof item === "string")) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
