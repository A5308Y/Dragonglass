import { isDoable } from "./action-status";
import { actionNeedsAttention } from "./attention";
import { focusAbove } from "./project-focus";
import { isUnnamedPhoto, isVaultImage } from "./pictures";
import { projectsNeedingAction } from "./project-review";
import { actionSchedule, isAllDaySchedule } from "./schedule";
import { plainTitle } from "./text";
import type { Action, ActionChanges, GtdSnapshot, InboxItem, Project } from "./types";
import { addLocalDays, displayDate, localDate } from "../utils/date";

/**
 * Everything in the system that waits for a decision, for Decide to ask one at a time and for
 * Today to say when there is nothing left: Actions whose day has passed, Waiting Actions due for
 * follow-up, Active Projects nothing moves, and Inbox Items. The age of an Action is not among
 * them: that is only ever a hint (`action-age.ts`).
 */
export type DecisionKind = "passed" | "follow-up" | "stuck" | "inbox";

export const DECISION_CHOICES = [
  "did-it", "today", "another-week", "let-go", "arrived", "ask-again", "next-step", "someday", "open", "delete",
] as const;
export type DecisionChoice = (typeof DECISION_CHOICES)[number];

export interface DecisionOption {
  choice: DecisionChoice;
  label: string;
  /** What it does, in a few words: nothing here changes something the button didn't say. */
  hint: string;
  /** Asks for words and a context before it is done. */
  needsWords: boolean;
}

export interface Decision {
  /** Kind and id: what putting it off is remembered by. */
  key: string;
  kind: DecisionKind;
  id: string;
  /** Where it comes from, and why it asks now. */
  source: string;
  title: string;
  /** What the words start from, when a choice asks for them. */
  words: string;
  options: DecisionOption[];
}

/** How far "Another week" moves something. */
const ANOTHER_WEEK_DAYS = 7;
/** Seconds a decision takes, roughly: what "About 5 minutes" is counted from. */
const SECONDS_EACH = 40;

/** Which decisions wait until a later day, by key: the first day they ask again. */
export type PutOff = Readonly<Record<string, string>>;

export function decisions(snapshot: GtdSnapshot, today: string): Decision[] {
  const needing = snapshot.actions.filter((action) => actionNeedsAttention(action, today));
  const waiting = needing.filter((action) => action.status === "waiting");
  const passed = needing.filter((action) => action.status !== "waiting");
  const byDay = (day: (action: Action) => string) => (left: Action, right: Action) =>
    day(left).localeCompare(day(right)) || left.title.localeCompare(right.title);
  const byTitle = (left: Project, right: Project) => left.title.localeCompare(right.title);
  const inFocus = (project: Project) => focusAbove(project.id, snapshot.projectsById) !== undefined;
  return [
    // What is to come first can't without a next step.
    ...projectsNeedingAction(snapshot.projects, snapshot.actions).filter(inFocus).sort(byTitle)
      .map((project) => ({ ...stuckDecision(project), source: "In focus, with nothing to do next" })),
    ...passed.sort(byDay((action) => passedDay(action, today))).map((action) => passedDecision(action, today)),
    ...waiting.sort(byDay((action) => action.followUp ?? action.due ?? "")).map((action) => followUpDecision(action, today)),
    ...projectsNeedingAction(snapshot.projects, snapshot.actions)
      .filter((project) => !inFocus(project)).sort(byTitle).map(stuckDecision),
    ...[...snapshot.inboxItems]
      .sort((left, right) => capturedAt(left).localeCompare(capturedAt(right)) || byName(left, right))
      .map(inboxDecision),
  ];
}

/** Splits the decisions into those to ask today and how many wait for a later day. */
export function askedToday(all: readonly Decision[], putOff: PutOff, today: string): { open: Decision[]; putOff: number } {
  const open = all.filter((decision) => !((putOff[decision.key] ?? "") > today));
  return { open, putOff: all.length - open.length };
}

/** Puts a decision off until tomorrow, and forgets those whose day has come. */
export function putOffUntilTomorrow(putOff: PutOff, key: string, today: string): Record<string, string> {
  return { ...Object.fromEntries(Object.entries(putOff).filter(([, day]) => day > today)), [key]: addLocalDays(today, 1) };
}

/** Reads what a device stored, dropping anything that isn't a day by key. */
export function parsePutOff(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry[1])));
}

/** Whole minutes the decisions take, at least one. */
export function decisionMinutes(count: number): number {
  return Math.max(1, Math.round((count * SECONDS_EACH) / 60));
}

/** What "Do it today" writes: whatever day had passed is today now, and the Action is in focus. */
export function doTodayChanges(action: Action, today: string): ActionChanges {
  return {
    ...(action.due && action.due < today ? { due: today } : {}),
    ...(action.status === "scheduled" && action.scheduledStart && scheduledDay(action.scheduledStart) < today ? { scheduledStart: today } : {}),
    focus: true,
  };
}

/** What "Another week" writes: every day that has passed is a week from today, at the time of day it had. */
export function anotherWeekChanges(action: Action, today: string): ActionChanges {
  const day = addLocalDays(today, ANOTHER_WEEK_DAYS);
  return {
    ...(action.due && action.due < today ? { due: day } : {}),
    ...(action.status === "waiting" && (action.followUp || !action.due) ? { followUp: day } : {}),
    ...(action.status === "scheduled" && action.scheduledStart && scheduledDay(action.scheduledStart) < today
      ? { scheduledStart: movedStart(action.scheduledStart, day) } : {}),
  };
}

function passedDecision(action: Action, today: string): Decision {
  const day = passedDay(action, today);
  const missed = action.status === "scheduled" && !(action.due && action.due < today);
  const later = displayDate(addLocalDays(today, ANOTHER_WEEK_DAYS));
  return {
    key: `passed:${action.id}`, kind: "passed", id: action.id,
    source: `${missed ? "Was on the calendar for" : "Was due"} ${displayDate(day)}`,
    title: plainTitle(action.title), words: action.title,
    options: [
      option("did-it", "Did it", "Done"),
      option("today", "Do it today", "In focus today"),
      option("another-week", "Another week", `${missed ? "On" : "Due"} ${later}`),
      option("let-go", "Let it go", "Cancelled"),
    ],
  };
}

function followUpDecision(action: Action, today: string): Decision {
  const later = displayDate(addLocalDays(today, ANOTHER_WEEK_DAYS));
  return {
    key: `follow-up:${action.id}`, kind: "follow-up", id: action.id,
    source: action.waitingSince ? `Waiting since ${displayDate(action.waitingSince)}` : "Waiting",
    title: plainTitle(action.title), words: `Ask again: ${action.title}`,
    options: [
      option("arrived", "It arrived", "Done"),
      option("ask-again", "Ask again", "A new Next Action", true),
      option("another-week", "Another week", `Follow up ${later}`),
      option("let-go", "Let it go", "Cancelled"),
    ],
  };
}

function stuckDecision(project: Project): Decision {
  return {
    key: `stuck:${project.id}`, kind: "stuck", id: project.id,
    source: "Active Project with nothing to do next",
    title: plainTitle(project.title), words: "",
    options: [
      option("next-step", "Add the next step", "A Next Action", true),
      option("someday", "Someday/Maybe", "Not now, not lost"),
      option("open", "Open the Project", "To look closer, or finish it"),
    ],
  };
}

function inboxDecision(item: InboxItem): Decision {
  const picture = isVaultImage(item.file);
  // A photo's file name is no words to start from, nor a name for a Project.
  const unnamed = picture && isUnnamedPhoto(item.file.name);
  return {
    key: `inbox:${item.id}`, kind: "inbox", id: item.id,
    source: `Inbox, captured ${displayDate(item.created)}`,
    title: unnamed ? "Photo" : plainTitle(item.title), words: unnamed ? "" : item.title,
    options: [
      option("next-step", "A Next Action", "Words and place", true),
      ...(picture ? [] : [option("someday", "Someday/Maybe", "Not now, not lost")]),
      option("did-it", "Did it", "Done just now"),
      option("delete", "Delete", "To the trash"),
      option("open", "More choices", picture ? "Reference, Project, Someday, Waiting" : "Project, Waiting, Calendar, Reference"),
    ],
  };
}

function option(choice: DecisionChoice, label: string, hint: string, needsWords = false): DecisionOption {
  return { choice, label, hint, needsWords };
}

/** The earliest day of the Action's that has passed. */
function passedDay(action: Action, today: string): string {
  const days = [action.due, action.status === "scheduled" && action.scheduledStart ? scheduledDay(action.scheduledStart) : undefined];
  return days.filter((day): day is string => Boolean(day) && day! < today).sort()[0] ?? today;
}

export function scheduledDay(scheduledStart: string): string {
  return isAllDaySchedule(scheduledStart) ? scheduledStart : localDate(new Date(scheduledStart));
}

function movedStart(scheduledStart: string, day: string): string {
  if (isAllDaySchedule(scheduledStart)) return day;
  const old = new Date(scheduledStart);
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date, old.getHours(), old.getMinutes()).toISOString();
}

/** "Photo 2" after "Photo" and before "Photo 10": photos added together have the same time. */
function byName(left: InboxItem, right: InboxItem): number {
  const stem = (item: InboxItem) => item.title.replace(/\.\w+$/, "");
  return stem(left).localeCompare(stem(right), undefined, { numeric: true });
}

function capturedAt(item: InboxItem): string {
  return item.createdAt ?? item.created;
}

/**
 * The open Actions meant for today, without a time of day: in focus, brought along by a Project in
 * focus (`along`), due today, or on the calendar for the whole day. Those with a time stand under
 * what is fixed.
 */
export function forToday(actions: readonly Action[], today: string, along: ReadonlySet<string> = new Set()): Action[] {
  return actions
    .filter((action) => isDoable(action.status))
    .filter((action) => {
      const schedule = action.status === "scheduled" ? actionSchedule(action.scheduledStart, action.durationMinutes) : undefined;
      if (schedule?.kind === "timed") return false;
      return action.focus === true || along.has(action.id) || action.due === today || (schedule?.kind === "all-day" && schedule.date === today);
    })
    .sort((left, right) => Number(right.focus === true) - Number(left.focus === true)
      || Number(along.has(right.id)) - Number(along.has(left.id))
      || (left.priority ?? Infinity) - (right.priority ?? Infinity) || left.title.localeCompare(right.title));
}
