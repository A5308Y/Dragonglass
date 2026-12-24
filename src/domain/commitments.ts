/**
 * What the calendar says about right now, for "What to do next?": the commitment under way and the
 * next one with a time of day, from Dragonglass's Calendar Actions and the Google Calendar events the
 * bridge reads. All-day entries leave the day free, so they are no commitment here.
 *
 * The next commitment shortens the time there is; it never lengthens it, and a time the person picks wins.
 */

import { AVAILABLE_MINUTES, AVAILABLE_TIMES, type AvailableTime } from "./check-in";
import { actionSchedule } from "./schedule";
import { plainTitle } from "./text";
import type { Action } from "./types";

/** An event as the calendar bridge's `list` operation gives it. */
export interface CalendarEvent {
  summary: string;
  /** An RFC3339 timestamp, or a plain date for an all-day event. */
  start: string;
  end: string;
  allDay: boolean;
}

export interface Commitment {
  title: string;
  start: Date;
  end: Date;
}

export interface Commitments {
  /** Under way now; the one that started last. */
  current: Commitment | null;
  /** The next to start, if that is near enough to matter (`HORIZON_MINUTES`). */
  next: Commitment | null;
}

/** A commitment later than this doesn't limit anything: open-ended time is counted as this long. */
export const HORIZON_MINUTES = AVAILABLE_MINUTES.open;

/** How much time there is: one of the check-in's answers, or until the next commitment. */
export const TIME_CHOICES = [...AVAILABLE_TIMES, "next"] as const;
export type TimeChoice = (typeof TIME_CHOICES)[number];

/** `auto`: the answer carried over, shortened by the calendar. `next` and `chosen`: what the person picked. */
export type TimeSource = "auto" | "next" | "chosen";

export function commitments(actions: readonly Action[], events: readonly CalendarEvent[], now: Date): Commitments {
  const byStart = allCommitments(actions, events);
  return {
    current: byStart.filter((entry) => entry.start <= now && entry.end > now).at(-1) ?? null,
    next: byStart.find((entry) => entry.start > now && minutesUntil(entry, now) <= HORIZON_MINUTES) ?? null,
  };
}

/** What is still to come today, or under way, in order. */
export function upcomingToday(actions: readonly Action[], events: readonly CalendarEvent[], now: Date): Commitment[] {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return allCommitments(actions, events).filter((entry) => entry.end > now && entry.start < tomorrow);
}

/** Everything with a time of day, by start. */
function allCommitments(actions: readonly Action[], events: readonly CalendarEvent[]): Commitment[] {
  const all = new Map<string, Commitment>();
  const add = (title: string, start: Date, end: Date) => {
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    // A Calendar Action mirrored to a calendar that is read too comes back as an event: one is enough.
    const key = `${start.getTime()}\n${title}`;
    if (!all.has(key)) all.set(key, { title: plainTitle(title), start, end });
  };
  for (const action of actions) {
    if (action.status !== "scheduled") continue;
    const schedule = actionSchedule(action.scheduledStart, action.durationMinutes);
    if (schedule?.kind !== "timed") continue;
    const start = new Date(schedule.start);
    add(action.title, start, new Date(start.getTime() + schedule.durationMinutes * 60_000));
  }
  for (const event of events) {
    if (!event.allDay) add(event.summary.trim() || "Busy", new Date(event.start), new Date(event.end));
  }
  return [...all.values()].sort((left, right) => left.start.getTime() - right.start.getTime());
}

export function minutesUntil(commitment: Commitment, now: Date): number {
  return Math.floor((commitment.start.getTime() - now.getTime()) / 60_000);
}

/** The minutes there are, and whether the next commitment is what limits them. */
export function freeTime(source: TimeSource, answer: AvailableTime, next: Commitment | null, now: Date): { minutes: number; untilNext: boolean } {
  const answered = AVAILABLE_MINUTES[answer];
  if (!next || source === "chosen") return { minutes: answered, untilNext: false };
  const until = Math.max(1, minutesUntil(next, now));
  return source === "next" || until < answered ? { minutes: until, untilNext: true } : { minutes: answered, untilNext: false };
}

/** The check-in's answer that comes closest without promising more, for the record. */
export function availableFor(minutes: number): AvailableTime {
  return [...AVAILABLE_TIMES].reverse().find((time) => AVAILABLE_MINUTES[time] <= minutes) ?? "15m";
}

/** Local `HH:MM`. */
export function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export interface HorizonSlot {
  time: string;
  title: string;
  minutes: number;
  free: boolean;
}

/** Start-sorted commitments from upcomingToday. Only show known gaps, never assume a free evening. */
export function horizonSchedule(entries: readonly Commitment[], now: Date, calendarProblem: string): HorizonSlot[] {
  const slots: HorizonSlot[] = [];
  let cursor = now;
  for (const entry of entries) {
    const gap = minutesUntil(entry, cursor);
    if (gap > 0 && !calendarProblem) {
      slots.push({ time: clock(cursor), title: `${gap} min free`, minutes: gap, free: true });
    }
    const start = Math.max(now.getTime(), entry.start.getTime());
    slots.push({
      time: `${clock(entry.start)} – ${clock(entry.end)}`, title: entry.title,
      minutes: Math.max(1, Math.round((entry.end.getTime() - start) / 60_000)), free: false,
    });
    if (entry.end > cursor) cursor = entry.end;
  }
  return slots;
}
