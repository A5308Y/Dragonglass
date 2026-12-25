import { addLocalDays } from "../utils/date";
import { saidScale, type CheckIn } from "./check-in";
import { localDayOf, progress, weekdayIndex, type DayProgress } from "./progress";
import { projectArea } from "./project-hierarchy";
import type { SittingSession } from "./sitting";
import type { Action, Project } from "./types";
import type { UsageEntry } from "./usage-log";
import { viewUsage, type ViewUsage } from "./view-usage";

/**
 * What the Statistics view draws. Like the board's progress, it is all read from what is there
 * already (Actions, Projects, the Sitting log, the check-ins, the usage log): nothing is counted along or stored.
 */

/** The weeks in the graphs by week, ending with this one. */
export const STATISTICS_WEEKS = 12;

/** Areas with a colour of their own; hours in any others are added up in the rest. */
export const STATISTICS_AREAS = 4;

/** Contexts with a row of their own; Actions in any others are added up in "Other". */
export const STATISTICS_CONTEXTS = 5;

export interface WeekStatistics {
  /** The week's Monday, `YYYY-MM-DD`. */
  start: string;
  /** Actions created, whatever became of them. */
  added: number;
  /** Actions done. */
  finished: number;
  /** Seconds focused in each of `Statistics.areas`, in the same order. */
  focus: number[];
  /** Averages of the week's check-ins, 1 to 5; null in a week without any. */
  energy: number | null;
  mood: number | null;
  /** Time in Dragonglass's views, and how often one was opened. */
  usage: { seconds: number; visits: number };
}

export interface Statistics {
  today: string;
  /** A year of days, whole weeks from Monday, ending with today. */
  days: DayProgress[];
  /** Over the same year as `days`. */
  totals: { done: number; activeDays: number; focusSeconds: number; projects: number };
  /** Oldest first. */
  weeks: WeekStatistics[];
  /** The areas with time in `weeks`, the year's most worked on first; `rest` adds up what has no colour of its own. */
  areas: { name: string; rest: boolean }[];
  /** Where the year's Actions were done, most first, then the ones added up or without a context. */
  contexts: { name: string; done: number }[];
  /** How much each view was used in `weeks`; `logging` is false when the usage log is switched off. */
  usage: Omit<ViewUsage, "weeks"> & { logging: boolean };
}

export interface StatisticsInput {
  actions: readonly Pick<Action, "status" | "created" | "completed" | "context">[];
  projects: readonly Project[];
  sessions: readonly Pick<SittingSession, "projectId" | "endedAt" | "focusedSeconds">[];
  checkIns: readonly Pick<CheckIn, "at" | "energy" | "tiredness" | "mood" | "stress" | "quick" | "unsaid" | "deleted">[];
  /** From `firstWeek` on; anything older isn't counted. */
  usage: readonly UsageEntry[];
  /** Whether the usage log is switched on. */
  logging: boolean;
  today: string;
}

/** The Monday of the first week shown. */
export function firstWeek(today: string): string {
  return addLocalDays(today, -weekdayIndex(today) - 7 * (STATISTICS_WEEKS - 1));
}

export function statistics(input: StatisticsInput): Statistics {
  const { today } = input;
  const { days } = progress(input.actions, input.sessions, today);
  const firstDay = days[0]!.date;
  const inYear = (value: string | undefined): boolean => {
    const day = value ? localDayOf(value) : null;
    return day !== null && day >= firstDay && day <= today;
  };

  const starts = Array.from({ length: STATISTICS_WEEKS }, (_, index) => addLocalDays(firstWeek(today), 7 * index));
  const weekIndex = new Map(starts.map((start, index) => [start, index]));
  /** The week a date or timestamp falls in, or -1 outside the weeks shown. */
  const weekOf = (value: string | undefined): number => {
    const day = value ? localDayOf(value) : null;
    return day === null || day > today ? -1 : weekIndex.get(addLocalDays(day, -weekdayIndex(day))) ?? -1;
  };

  const added = starts.map(() => 0);
  const finished = starts.map(() => 0);
  const doneByContext = new Map<string, number>();
  for (const action of input.actions) {
    const created = weekOf(action.created);
    if (created >= 0) added[created]!++;
    // Cancelled Actions carry `completed` too.
    if (action.status !== "done") continue;
    const completed = weekOf(action.completed);
    if (completed >= 0) finished[completed]!++;
    if (inYear(action.completed)) add(doneByContext, action.context?.trim() ?? "", 1);
  }

  const sessions = input.sessions.filter((session) => inYear(session.endedAt));
  const focus = focusByArea(sessions, input.projects, starts.length, weekOf);
  const feelings = averages(input.checkIns, starts.length, weekOf);
  const { weeks: usageByWeek, ...usage } = viewUsage(input.usage, starts, weekOf);

  return {
    today,
    days,
    totals: {
      done: sum(days.map((day) => day.done)),
      activeDays: days.filter((day) => day.done + day.sittings > 0).length,
      focusSeconds: sum(sessions.map((session) => session.focusedSeconds)),
      projects: input.projects.filter((project) => project.status === "completed" && inYear(project.completed)).length,
    },
    weeks: starts.map((start, index) => ({
      start,
      added: added[index]!,
      finished: finished[index]!,
      focus: focus.weeks[index]!,
      energy: feelings.energy[index]!,
      mood: feelings.mood[index]!,
      usage: usageByWeek[index]!,
    })),
    areas: focus.areas,
    contexts: contextRows(doneByContext),
    usage: { ...usage, logging: input.logging },
  };
}

/**
 * Seconds focused a week in each area. An area is a Project's, or its top-level ancestor's; a Sitting
 * on a checklist or on a Project that is gone has none. Areas are ranked by the whole year, not by the
 * weeks shown, so that they keep their colours from one week to the next.
 */
function focusByArea(
  sessions: StatisticsInput["sessions"],
  projects: readonly Project[],
  weekCount: number,
  weekOf: (value: string) => number,
): { areas: Statistics["areas"]; weeks: number[][] } {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const year = new Map<string, number>();
  const shown = Array.from({ length: weekCount }, () => new Map<string, number>());
  for (const session of sessions) {
    if (session.focusedSeconds <= 0) continue;
    const area = projectArea(session.projectId, byId) ?? "";
    add(year, area, session.focusedSeconds);
    const week = weekOf(session.endedAt);
    if (week >= 0) add(shown[week]!, area, session.focusedSeconds);
  }
  const present = new Set(shown.flatMap((week) => [...week.keys()]));
  const ranked = ranking(year).filter((area) => area !== "" && present.has(area));
  const named = ranked.slice(0, STATISTICS_AREAS);
  const folded = ranked.length > named.length;
  const hasRest = folded || present.has("");
  return {
    areas: [
      ...named.map((name) => ({ name, rest: false })),
      ...(hasRest ? [{ name: folded ? "Other" : "No area", rest: true }] : []),
    ],
    weeks: shown.map((week) => {
      const seconds = named.map((area) => week.get(area) ?? 0);
      return hasRest ? [...seconds, sum([...week.values()]) - sum(seconds)] : seconds;
    }),
  };
}

/** A quick look carries the last answers over, so only filled-in check-ins say how a week felt. */
function averages(
  checkIns: StatisticsInput["checkIns"],
  weekCount: number,
  weekOf: (value: string) => number,
): { energy: (number | null)[]; mood: (number | null)[] } {
  const weeks = Array.from({ length: weekCount }, () => ({ energy: [] as number[], mood: [] as number[] }));
  for (const checkIn of checkIns) {
    if (checkIn.deleted || checkIn.quick) continue;
    const week = weeks[weekOf(checkIn.at)];
    if (!week) continue;
    for (const scale of ["energy", "mood"] as const) {
      const value = saidScale(checkIn, scale);
      if (value !== null) week[scale].push(value);
    }
  }
  return {
    energy: weeks.map((week) => mean(week.energy)),
    mood: weeks.map((week) => mean(week.mood)),
  };
}

function mean(values: readonly number[]): number | null {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

function contextRows(done: ReadonlyMap<string, number>): Statistics["contexts"] {
  const named = ranking(done).filter((context) => context !== "");
  // One context left over is shown by its name: "Other" would take the same row and say less.
  const own = named.length === STATISTICS_CONTEXTS + 1 ? named : named.slice(0, STATISTICS_CONTEXTS);
  const other = sum(named.slice(own.length).map((context) => done.get(context)!));
  const none = done.get("") ?? 0;
  return [
    ...own.map((name) => ({ name, done: done.get(name)! })),
    ...(other ? [{ name: "Other", done: other }] : []),
    ...(none ? [{ name: "No context", done: none }] : []),
  ];
}

/** The keys with the most first; equal ones by name, so that they don't swap places. */
function ranking(amounts: ReadonlyMap<string, number>): string[] {
  return [...amounts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map(([key]) => key);
}

function add(amounts: Map<string, number>, key: string, amount: number): void {
  amounts.set(key, (amounts.get(key) ?? 0) + amount);
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
