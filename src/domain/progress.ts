import { addLocalDays, displayDate, localDate, parseDateOnly } from "../utils/date";
import { plainTitle } from "./text";

/**
 * What got done, day by day: Actions ticked off and Sittings filed. Everything is
 * read from what the vault and the Sitting log already hold (`completed` on Done
 * Actions, `endedAt` on sessions), so there is nothing new to store or to merge
 * between devices.
 */

/**
 * How many weeks of days the board is sent, ending with this week: a year, for the grid's Year view.
 * It shows the last 12 (`recentWeeks` in `ActionBoard.elm`) unless asked for the year.
 */
export const PROGRESS_WEEKS = 53;

/** Days a week that may pass with nothing done before a streak ends. */
export const REST_DAYS_PER_WEEK = 2;

/** How far back a streak is followed; longer ones read as this many days. */
const STREAK_HORIZON_DAYS = 400;

export interface DayProgress {
  /** Local day, `YYYY-MM-DD`. */
  date: string;
  done: number;
  sittings: number;
}

export interface Streak {
  /** Days with something done in the streak, rest days not counted; today counts once it has something. */
  days: number;
  /** Rest days this week still allowed before the streak would end. */
  restDaysLeft: number;
}

export interface Progress {
  today: DayProgress;
  /** Oldest first, whole weeks from Monday, ending with today (the week's later days are left out). */
  days: DayProgress[];
  streak: Streak;
  /** The Actions finished today, newest first, so the board can keep the day's work in sight. */
  doneToday: FinishedToday[];
}

export interface FinishedToday {
  id: string;
  title: string;
  path: string;
  /** The board sums the day up by context; null when the Action has none. */
  context: string | null;
}

export interface DoneAction {
  status: string;
  context?: string;
  completed?: string;
  id?: string;
  title?: string;
  file?: { path: string };
}

export interface FiledSitting {
  endedAt: string;
}

/** The local day of a stored date or timestamp; a plain date is taken as it is. */
export function localDayOf(value: string): string | null {
  if (parseDateOnly(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : localDate(date);
}

/** Monday is 0, Sunday 6. */
export function weekdayIndex(day: string): number {
  const date = parseDateOnly(day);
  return date ? (date.getDay() + 6) % 7 : 0;
}

function countBy(values: Iterable<string | undefined>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    const day = localDayOf(value);
    if (day) counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
}

/**
 * Walks back from today. A day with something done adds to the streak; a day without
 * is a rest day of its week (Monday to Sunday), and the third in one week ends it.
 * Today without anything yet neither counts nor rests: it isn't over.
 */
export function streakOf(active: (day: string) => boolean, today: string): Streak {
  const restsByWeek = new Map<string, number>();
  const weekOf = (day: string) => addLocalDays(day, -weekdayIndex(day));
  let days = active(today) ? 1 : 0;
  for (let back = 1; back <= STREAK_HORIZON_DAYS; back++) {
    const day = addLocalDays(today, -back);
    if (active(day)) {
      days++;
      continue;
    }
    const week = weekOf(day);
    const rests = (restsByWeek.get(week) ?? 0) + 1;
    if (rests > REST_DAYS_PER_WEEK) break;
    restsByWeek.set(week, rests);
  }
  // Rests taken this week count against this week only, whether or not the streak reached them.
  let restsThisWeek = 0;
  for (let back = 1; back <= weekdayIndex(today); back++) {
    if (!active(addLocalDays(today, -back))) restsThisWeek++;
  }
  return { days, restDaysLeft: Math.max(0, REST_DAYS_PER_WEEK - restsThisWeek) };
}

export function progress(actions: readonly DoneAction[], sittings: readonly FiledSitting[], today: string): Progress {
  const done = countBy(actions.filter((action) => action.status === "done").map((action) => action.completed));
  const sat = countBy(sittings.map((session) => session.endedAt));
  const on = (date: string): DayProgress => ({ date, done: done.get(date) ?? 0, sittings: sat.get(date) ?? 0 });
  const first = addLocalDays(today, -(weekdayIndex(today) + 7 * (PROGRESS_WEEKS - 1)));
  const days: DayProgress[] = [];
  for (let day = first; day <= today; day = addLocalDays(day, 1)) days.push(on(day));
  return {
    today: on(today),
    days,
    streak: streakOf((day) => (done.get(day) ?? 0) + (sat.get(day) ?? 0) > 0, today),
    doneToday: finishedOn(actions, today),
  };
}

/** The Done Actions completed on `day`, the latest first (a plain date sorts after timestamps of that day). */
function finishedOn(actions: readonly DoneAction[], day: string): FinishedToday[] {
  return actions
    .filter((action) => action.status === "done" && action.completed && localDayOf(action.completed) === day)
    .sort((left, right) => (right.completed ?? "").localeCompare(left.completed ?? ""))
    .map((action) => ({ id: action.id ?? "", title: plainTitle(action.title ?? ""), path: action.file?.path ?? "", context: action.context?.trim() || null }));
}

// CELEBRATIONS

/** What the board shows for a moment after an Action is ticked off. */
export interface Celebration {
  /** E.g. "Done · 4 today". */
  headline: string;
  /** Finishing something that mattered more: the Project's last open Action, or on time. */
  big: boolean;
  /** Why it is big, when it is. */
  note?: string;
  /** Now and then something to look at or remember instead of nothing. */
  memory?: string;
  /** An address the view can show: an image from the Brainstorm inspiration folder. */
  image?: string;
}

export interface CelebratedAction {
  id: string;
  title: string;
  status: string;
  projectId?: string;
  due?: string;
  scheduledStart?: string;
  completed?: string;
}

export interface CelebrationInput {
  /** The Action as it was before it was ticked off. */
  action: CelebratedAction;
  /** Every Action as it is now, the ticked one done. */
  actions: readonly CelebratedAction[];
  projectTitle: (projectId: string) => string | undefined;
  today: string;
  images: readonly string[];
  /** In [0, 1); a parameter so the choice can be tested. */
  random: () => number;
}

/** Odds of an image, and of a memory instead, after any one Action. */
export const IMAGE_CHANCE = 0.2;
export const MEMORY_CHANCE = 0.25;

const OPEN = new Set(["next", "waiting", "scheduled"]);

function scheduledDay(action: CelebratedAction): string | null {
  return action.scheduledStart ? localDayOf(action.scheduledStart) : null;
}

/**
 * Something finished a while ago: preferably about a month back (three to six weeks),
 * otherwise anything from a week ago or more.
 */
export function memoryOf(actions: readonly CelebratedAction[], today: string, random: () => number): string | undefined {
  const finished = actions
    .filter((action) => action.status === "done" && action.completed)
    .map((action) => ({ action, day: localDayOf(action.completed!) }))
    .filter((entry): entry is { action: CelebratedAction; day: string } => entry.day !== null && entry.day <= addLocalDays(today, -7));
  if (!finished.length) return undefined;
  const aboutAMonth = finished.filter((entry) => entry.day >= addLocalDays(today, -42) && entry.day <= addLocalDays(today, -21));
  const pool = aboutAMonth.length ? aboutAMonth : finished;
  const pick = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!;
  return aboutAMonth.length
    ? `About a month ago you finished “${pick.action.title}”.`
    : `On ${displayDate(pick.day)} you finished “${pick.action.title}”.`;
}

export function celebration(input: CelebrationInput): Celebration {
  const { action, actions, today } = input;
  const doneToday = actions.filter((other) => other.status === "done" && other.completed && localDayOf(other.completed) === today).length;
  const headline = `Done · ${Math.max(1, doneToday)} today`;

  let note: string | undefined;
  const projectTitle = action.projectId ? input.projectTitle(action.projectId) : undefined;
  if (action.projectId && projectTitle !== undefined
    && !actions.some((other) => other.id !== action.id && other.projectId === action.projectId && OPEN.has(other.status))) {
    note = `That was the last open Action of “${projectTitle}”.`;
  } else if (action.status === "scheduled" && scheduledDay(action) === today) {
    note = "Done on the day it was planned for.";
  } else if (action.due && today <= action.due) {
    note = action.due === today ? "Done on its due date." : "Done before its due date.";
  }

  const roll = input.random();
  const result: Celebration = { headline, big: note !== undefined, ...(note ? { note } : {}) };
  if (roll < IMAGE_CHANCE && input.images.length) {
    result.image = input.images[Math.min(input.images.length - 1, Math.floor(input.random() * input.images.length))]!;
  } else if (roll < IMAGE_CHANCE + MEMORY_CHANCE) {
    const memory = memoryOf(actions.filter((other) => other.id !== action.id), today, input.random);
    if (memory) result.memory = memory;
  }
  return result;
}
