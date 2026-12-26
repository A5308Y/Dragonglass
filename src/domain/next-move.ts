/**
 * "What to do next?": the candidates for the next move, gathered by rules from fixed buckets
 * (Actions, processing, a Sitting, checklists, the body, the reading list, and list notes such as
 * books, podcasts or games), each with a score from the check-in and the day's health values.
 *
 * `ruleRank` orders them without asking anyone, so the view can draw at once; a model may then
 * reorder them (`next-move-ranking.ts`). Everything here is pure: the host gathers the input.
 */

import { DEFAULT_CLEANUP_EVERY_DAYS, DEFAULT_CLEANUP_SPOTS, parseCleanupEvery, parseCleanupSpots } from "./cleanup";
import { capacity, capacityLevel, type CheckInAnswers, type DayHealth, type EnergyNeed } from "./check-in";
import { actionNeedsAttention } from "./attention";
import { parseClockTimes } from "./clock-times";
import { clock } from "./commitments";
import { openFor } from "./action-age";
import { focusAbove, type FocusedProject } from "./project-focus";
import { actionSchedule } from "./schedule";
import { gameFacts, LEAST_GAME_MINUTES, sameName, STEAM_LIMIT, type FittingGame } from "./steam";
import { plainTitle } from "./text";
import type { Action, Project } from "./types";
import { addLocalDays, displayDate, localDate } from "../utils/date";

/** The longest estimate, in minutes, that makes a Next Action a quick win; `quickWinMinutes` in `ActionBoard.elm`. */
export const QUICK_WIN_MINUTES = 15;

/** The most Actions offered, so the model's prompt stays small. */
export const ACTION_LIMIT = 25;
/** The most items taken from each list note, from its top: the order in the note is the preference. */
export const LIST_ITEM_LIMIT = 8;
/** The most reading-list Actions offered. */
export const READING_LIMIT = 5;
/** How many suggestions the view shows first. */
export const TOP_COUNT = 5;
/** The most suggestions among the first from one bucket, so the top isn't all one kind. */
const BUCKET_SHARE = 3;
/** A Calendar Action is suggested from this long before its start. */
export const CALENDAR_LEAD_MINUTES = 15;
/** What the mode the person is in adds to an Action that has it, and takes from one that has another. */
const MODE_FITS = 25;
const MODE_DIFFERS = 15;
/** A gap this long between Sittings counts as a break. */
const BREAK_GAP_MINUTES = 15;

/** "What to do next?" settings. */
export interface NextMoveSettings {
  /** The vault-relative JSON file holding the check-ins; Life Atlas reads it too. */
  checkInPath: string;
  /** Local `HH:MM` times at which to ask for a check-in; empty never asks. */
  checkInReminders: string[];
  /** Small spots to clean, one of which Today offers every `cleanupEveryDays` days; 0 never does. */
  cleanupSpots: string[];
  cleanupEveryDays: number;
  /** The folder whose notes are lists to suggest from (books, podcasts, games…). */
  listsDirectory: string;
  /** The ChatGPT plan's model that ranks; empty uses the Chat's model. */
  model: string;
  /** Sends the day's health values with the check-in to the model. */
  sendHealth: boolean;
  /** A night with a sleep score under this opens the view on low energy; 0 never does. */
  poorNightBelow: number;
  /** Where the daily notes Life Atlas writes are; empty uses the core Daily notes settings. */
  dailyNoteFolder: string;
  /** Their file name as a date format (`YYYY-MM-DD`); empty uses the core Daily notes settings. */
  dailyNoteFormat: string;
  /** Google calendars whose events limit the time there is, read through the calendar bridge; empty reads none. */
  calendarIds: string[];
}

export const DEFAULT_NEXT_MOVE: NextMoveSettings = {
  checkInPath: "GTD/check-ins.json",
  checkInReminders: ["10:00", "15:00", "20:00"],
  cleanupSpots: [...DEFAULT_CLEANUP_SPOTS],
  cleanupEveryDays: DEFAULT_CLEANUP_EVERY_DAYS,
  listsDirectory: "GTD/Lists",
  model: "",
  sendHealth: true,
  poorNightBelow: 70,
  dailyNoteFolder: "",
  dailyNoteFormat: "",
  calendarIds: ["primary"],
};

export function parseNextMoveSettings(value: unknown): NextMoveSettings {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const path = (key: keyof NextMoveSettings) =>
    typeof saved[key] === "string" ? (saved[key] as string).trim().replace(/^\/+|\/+$/g, "") : "";
  return {
    checkInPath: path("checkInPath") || DEFAULT_NEXT_MOVE.checkInPath,
    checkInReminders: saved.checkInReminders === undefined ? [...DEFAULT_NEXT_MOVE.checkInReminders] : parseClockTimes(saved.checkInReminders),
    cleanupSpots: parseCleanupSpots((Array.isArray(saved.cleanupSpots) ? saved.cleanupSpots : DEFAULT_CLEANUP_SPOTS).join("\n")),
    cleanupEveryDays: parseCleanupEvery(saved.cleanupEveryDays),
    listsDirectory: path("listsDirectory") || DEFAULT_NEXT_MOVE.listsDirectory,
    model: typeof saved.model === "string" ? saved.model.trim() : DEFAULT_NEXT_MOVE.model,
    sendHealth: saved.sendHealth !== false,
    poorNightBelow: parsePoorNight(saved.poorNightBelow),
    dailyNoteFolder: path("dailyNoteFolder"),
    dailyNoteFormat: typeof saved.dailyNoteFormat === "string" ? saved.dailyNoteFormat.trim() : "",
    calendarIds: Array.isArray(saved.calendarIds) ? parseCalendarIds(saved.calendarIds.join("\n")) : [...DEFAULT_NEXT_MOVE.calendarIds],
  };
}

/** A sleep score from 0 (never) to 100; anything else is the default. */
export function parsePoorNight(value: unknown): number {
  const score = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof score === "number" && score >= 0 && score <= 100 ? Math.round(score) : DEFAULT_NEXT_MOVE.poorNightBelow;
}

/** Calendar IDs as typed in the settings, one per line. */
export function parseCalendarIds(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))];
}

export type CandidateAct =
  | { kind: "open-action"; actionId: string }
  /** Opens the Sitting view on a Project; an empty id means the Actions in focus. */
  | { kind: "sitting"; projectId: string }
  | { kind: "process-inbox" }
  | { kind: "open-feeds" }
  | { kind: "checklist"; path: string }
  | { kind: "open-note"; path: string }
  /** A game of the person's, by Steam's id. */
  | { kind: "open-game"; appId: string }
  /** Nothing to open: a walk, a glass of water. Choosing it is recorded all the same. */
  | { kind: "none" };

export interface Candidate {
  /** Unique among one check-in's candidates: the bucket and `ref`. */
  id: string;
  /** `actions`, `process`, `sitting`, `checklists`, `body`, `reading`, `list`. */
  bucket: string;
  /** The bucket as shown: "Action", "Body", or a list note's name ("Games"). */
  label: string;
  /** What it points at: an Action id, a note path (with `#n` for a list item), a fixed key. */
  ref: string;
  title: string;
  minutes?: number;
  energy?: EnergyNeed;
  /** Short facts for the person and the model: "due today", "in focus", "last meal 5 h ago". */
  facts: string[];
  /** The Project breadcrumb of an Action. */
  project?: string;
  context?: string;
  mode?: string;
  focus?: boolean;
  /** The Project in focus an Action belongs to, by its title. */
  focusProject?: string;
  /** Set on the one step that Project brings along: whose turn it is, from 0, and when the Project was last worked on. */
  along?: { turn: number; lastWorked: number | undefined };
  /** A Calendar Action at its time: it takes as long as it takes, whatever else is coming up. */
  fixed?: boolean;
  act: CandidateAct;
  /** The rules' estimate of how well it fits now; higher is better. */
  score: number;
}

/** A note in the lists folder: each open list line is something to suggest. */
export interface ListNote {
  path: string;
  title: string;
  /** Defaults for the items, from the note's frontmatter. */
  minutes?: number;
  energy?: EnergyNeed;
  /** `evening`, `weekend`, `break` or `any`. */
  when: ListWhen;
  items: string[];
}

export const LIST_WHENS = ["any", "evening", "weekend", "break"] as const;
export type ListWhen = (typeof LIST_WHENS)[number];

export interface SittingFacts {
  /** The running session's subject, when one runs. */
  running: { projectId: string; title: string } | null;
  /** Focused minutes since the last break of at least `BREAK_GAP_MINUTES`, the running session's included. */
  minutesWithoutBreak: number;
  /** The last filed session, if it ended in the last two hours. */
  recent: { title: string; stoppedEarly: boolean; minutesAgo: number } | null;
}

export interface NextMoveInput {
  now: Date;
  today: string;
  answers: CheckInAnswers;
  /** The minutes there are, already shortened by the calendar (`freeTime`). */
  minutes: number;
  health: DayHealth;
  /** The low energy in `answers` is a guess from a poor night: heavy Actions then come last instead of being left out. */
  guessedLow: boolean;
  actions: readonly Action[];
  projectsById: ReadonlyMap<string, Project>;
  /** The Projects in focus, the one whose turn it is first. */
  focusedProjects: readonly FocusedProject[];
  /** Project id → breadcrumb, for showing. */
  breadcrumbs: ReadonlyMap<string, string>;
  inbox: { count: number; oldestDays: number };
  feedsUnread: number;
  readingContext: string;
  sitting: SittingFacts;
  dailyChecklist: { path: string; title: string } | null;
  focusReset: { path: string; title: string } | null;
  lists: readonly ListNote[];
  /** The person's Steam games that fit how they said they are, the best first; none without a check-in. */
  games: readonly FittingGame[];
  /** Candidate ids set aside in the last few hours, which sink. */
  recentlyDismissed: ReadonlySet<string>;
  /** The Action chosen last in this check-in, or empty: it stays while it is open, though it may no longer fit the time left. */
  startedActionId: string;
}

/** Every candidate for the next move, each with its score. */
export function candidates(input: NextMoveInput): Candidate[] {
  const all = [
    ...calendarCandidates(input),
    ...actionCandidates(input),
    ...processCandidates(input),
    ...sittingCandidates(input),
    ...checklistCandidates(input),
    ...bodyCandidates(input),
    ...readingCandidates(input),
    ...listCandidates(input),
    ...steamCandidates(input),
  ];
  return all.map((candidate) => (input.recentlyDismissed.has(candidate.id) ? { ...candidate, score: candidate.score - 25 } : candidate));
}

/**
 * The candidates in the rules' order: by score, but no more than `BUCKET_SHARE` of one bucket
 * among the first `TOP_COUNT`, so a long list of Actions doesn't hide a walk or a meal.
 */
export function ruleRank(all: readonly Candidate[]): Candidate[] {
  const sorted = [...all].sort((left, right) => right.score - left.score || left.title.localeCompare(right.title));
  const top: Candidate[] = [];
  const rest: Candidate[] = [];
  const counts = new Map<string, number>();
  for (const candidate of sorted) {
    const count = counts.get(candidate.bucket) ?? 0;
    if (top.length < TOP_COUNT && count < BUCKET_SHARE) {
      top.push(candidate);
      counts.set(candidate.bucket, count + 1);
    } else {
      rest.push(candidate);
    }
  }
  return [...top, ...rest];
}

/**
 * The session's suggestions after something changed elsewhere (an Action done, a checklist run, a
 * list line ticked): what is gone leaves, what stays keeps its place, and what is new goes in by its
 * score, so finishing one thing doesn't reshuffle the rest under the reader. A list item counts as
 * the same only with the same text, since its id is its place in the note.
 */
export function keepOrder(shown: readonly Candidate[], fresh: readonly Candidate[]): Candidate[] {
  const freshByKey = new Map(fresh.map((candidate) => [sameKey(candidate), candidate]));
  const kept = shown.flatMap((candidate) => {
    const now = freshByKey.get(sameKey(candidate));
    return now ? [now] : [];
  });
  const keptKeys = new Set(kept.map(sameKey));
  const added = fresh
    .filter((candidate) => !keptKeys.has(sameKey(candidate)))
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title));
  const merged = [...kept];
  for (const candidate of added) {
    const before = merged.findIndex((other) => !added.includes(other) && other.score < candidate.score);
    if (before === -1) merged.push(candidate);
    else merged.splice(before, 0, candidate);
  }
  return merged;
}

/** The modes the Next Actions of current work have, the most used first, for saying which one fits now. */
export function modesInUse(actions: readonly Action[], projectsById: ReadonlyMap<string, Project>): string[] {
  return inUse(actions, projectsById, (action) => action.mode);
}

/** Their contexts likewise, without the reading list's, which has suggestions of its own. */
export function contextsInUse(actions: readonly Action[], projectsById: ReadonlyMap<string, Project>, readingContext: string): string[] {
  return contextCounts(actions, projectsById, readingContext).map((entry) => entry.name);
}

/** The same contexts with how many Next Actions each has. */
export function contextCounts(
  actions: readonly Action[], projectsById: ReadonlyMap<string, Project>, readingContext: string,
): { name: string; count: number }[] {
  return countInUse(actions, projectsById, (action) => action.context === readingContext ? undefined : action.context);
}

function inUse(
  actions: readonly Action[],
  projectsById: ReadonlyMap<string, Project>,
  detail: (action: Action) => string | undefined,
): string[] {
  return countInUse(actions, projectsById, detail).map((entry) => entry.name);
}

function countInUse(
  actions: readonly Action[],
  projectsById: ReadonlyMap<string, Project>,
  detail: (action: Action) => string | undefined,
): { name: string; count: number }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const action of actions) {
    const name = detail(action)?.trim();
    if (!name || action.status !== "next" || !belongsToCurrentWork(action, projectsById)) continue;
    const entry = counts.get(name.toLowerCase());
    if (entry) entry.count += 1;
    else counts.set(name.toLowerCase(), { name, count: 1 });
  }
  return [...counts.values()].sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
}

/** What makes two gatherings' candidates the same suggestion. */
export function sameKey(candidate: Pick<Candidate, "id" | "bucket" | "title">): string {
  return candidate.bucket === "list" ? `${candidate.id}\n${candidate.title}` : candidate.id;
}

/** The least time Today suggests a Sitting for. */
export const LEAST_SITTING_MINUTES = 25;
/** This much focus without a break, and Today suggests one beside the next Sitting. */
const BREAK_AFTER_MINUTES = 50;

/** What Today suggests: something to sit down to, and something else, usually short. */
export interface TodaySuggestions {
  /** The Action to spend a Sitting on. */
  sitting: Candidate | null;
  other: Candidate | null;
  /** `other` when nothing easy is open: Today then offers a piece of upkeep instead (`upkeep.ts`). */
  otherKind: "fixed" | "started" | "break" | "easy" | "other";
  /** The check-in says that something easy fits now: little energy, or much stress. */
  easyFits: boolean;
}

/** Done in a few minutes: estimated so, or, without an estimate, light. */
function isShort(candidate: Candidate): boolean {
  return candidate.minutes === undefined ? candidate.energy === "low" : candidate.minutes <= QUICK_WIN_MINUTES;
}

/** Short, and not heavy: what Today can always offer to start with. */
function isEasy(candidate: Candidate): boolean {
  return isShort(candidate) && candidate.energy !== "high";
}

/**
 * The Actions worth a Sitting, the best first. A Sitting is a stretch of work on an Action, not all
 * of it, so one estimated at more than the time there is counts too.
 */
function sittingActions(input: NextMoveInput): Candidate[] {
  if (input.sitting.running || input.minutes < LEAST_SITTING_MINUTES) return [];
  const all = withProjectSteps(input, fittingActions({ ...input, minutes: Number.MAX_SAFE_INTEGER }).filter((candidate) => !isShort(candidate)));
  // What was starred by hand, then a step of each Project in focus by turns, then the rest.
  const place = (candidate: Candidate) => (candidate.focus ? -1 : candidate.along?.turn ?? Number.MAX_SAFE_INTEGER);
  return all.sort((left, right) => heavyLast(input, left, right) || place(left) - place(right) || right.score - left.score);
}

/**
 * Today's two suggestions, so that starting needs no deciding: a Sitting on what is in focus (an
 * Action, else the next step of the Project not worked on for longest, else the Action the rules put first), and something easy for a few minutes: a light one when the check-in calls for it. `pickEasy` says which of the easy ones, all of them a good start. `ruled` is the rules'
 * order, `startedId` the Action being done from "What to do next?", `aside` what was set aside there.
 */
export function todaySuggestions(
  input: NextMoveInput, ruled: readonly Candidate[], startedId = "", aside: ReadonlySet<string> = new Set(),
  pickEasy: (easy: readonly Candidate[]) => Candidate | undefined = (easy) => easy[0],
): TodaySuggestions {
  const open = (candidate: Candidate) => candidate.id === startedId || (!aside.has(candidate.id) && !input.recentlyDismissed.has(candidate.id));
  const started = ruled.find((candidate) => candidate.id === startedId);
  const worth = sittingActions(input).filter(open);
  const sitting = worth.find((candidate) => candidate.id === startedId) ?? worth[0] ?? null;
  // The rules' own Sitting would be a second one.
  const rest = ruled.filter((candidate) => open(candidate) && candidate.id !== sitting?.id && candidate.bucket !== "sitting");
  const actions = rest.filter((candidate) => candidate.act.kind === "open-action" && candidate.bucket === "actions");
  const tense = input.answers.stress >= 4;
  const low = capacityLevel(input.answers) === "low";
  // All that fit, not only those among the rules' first `ACTION_LIMIT`.
  const easy = [...actions, ...rankedActions(input).filter((candidate) => open(candidate) && candidate.id !== sitting?.id)]
    .filter((candidate, index, all) => isEasy(candidate) && all.findIndex((other) => other.id === candidate.id) === index);
  const light = low || tense ? easy.filter((candidate) => candidate.energy === "low") : [];
  // A guess from a poor night has a line of its own on Today.
  const easyFits = tense || (low && !input.guessedLow);
  const pick = (other: Candidate | undefined, otherKind: TodaySuggestions["otherKind"]) => other && { sitting, other, otherKind, easyFits };
  return pick(actions.find((candidate) => candidate.fixed), "fixed")
    ?? pick(started && started.id !== sitting?.id ? started : undefined, "started")
    ?? pick(input.sitting.minutesWithoutBreak >= BREAK_AFTER_MINUTES ? rest.find((candidate) => candidate.id === "body:break") : undefined, "break")
    ?? pick(pickEasy(light.length ? light : easy), "easy")
    ?? pick(actions[0] ?? rest[0], "other")
    ?? { sitting, other: null, otherKind: "other", easyFits };
}

/**
 * Any of the easy ones, by chance, so that Today doesn't start with the same thing every time. The one
 * picked before (`kept`) stays while it is among them, until it is done or set aside: if looking again
 * brought another, looking for a nicer one would be a way to put things off.
 */
export function variedPick(easy: readonly Candidate[], kept: string, random: () => number = Math.random): Candidate | undefined {
  return easy.find((candidate) => candidate.id === kept) ?? easy[Math.floor(random() * easy.length)];
}

/** The rules' order with one suggestion first: the one tapped on Today, which the view opens on. */
export function leadWith(ruled: readonly Candidate[], input: NextMoveInput, id: string): Candidate[] {
  const lead = [ruled, sittingActions(input), rankedActions(input)].flat().find((candidate) => candidate.id === id);
  return lead ? [lead, ...ruled.filter((candidate) => candidate.id !== id)] : [...ruled];
}

/** How many suggestions "Too much" leaves. */
export const CALM_COUNT = 3;

/**
 * "Too much": a few small things instead of five, for when the list itself is the problem. The
 * Focus Reset checklist first (it is for exactly this moment, so it comes even when the check-in
 * didn't call for it), then one thing for the body, then the lightest of the rest in the rules'
 * order: low energy or a quarter of an hour at most, else the rules' first.
 */
export function calmRank(ruled: readonly Candidate[], focusReset: { path: string; title: string } | null): Candidate[] {
  const picked: Candidate[] = [];
  const take = (candidate: Candidate | undefined) => {
    if (candidate && picked.length < CALM_COUNT && !picked.some((other) => other.id === candidate.id)) picked.push(candidate);
  };
  if (focusReset) {
    const id = `checklists:${focusReset.path}`;
    take(ruled.find((candidate) => candidate.id === id) ?? {
      id,
      bucket: "checklists",
      label: "Checklist",
      ref: focusReset.path,
      title: `Regain focus with “${focusReset.title}”`,
      minutes: 5,
      energy: "low",
      facts: ["too much at once"],
      act: { kind: "checklist", path: focusReset.path },
      score: 0,
    });
  }
  take(ruled.find((candidate) => candidate.bucket === "body"));
  const rest = ruled.filter((candidate) => !picked.some((other) => other.id === candidate.id) && candidate.bucket !== "body");
  take(rest.find((candidate) => candidate.energy === "low" || (candidate.minutes !== undefined && candidate.minutes <= 15)) ?? rest[0]);
  for (const candidate of ruled) take(candidate);
  return picked;
}

/** How many minutes to give a suggestion: its own, or what the energy is good for, within the time there is. */
export function sliceMinutes(candidate: Pick<Candidate, "minutes" | "fixed">, answers: CheckInAnswers, available: number): number {
  if (candidate.fixed && candidate.minutes) return candidate.minutes;
  const level = capacityLevel(answers);
  const wanted = candidate.minutes ?? (level === "high" ? 90 : level === "low" ? 25 : 50);
  return Math.max(Math.min(5, available), Math.min(available, wanted));
}

/** A quick win as the Action Board has it (`isQuickWin`): light, or short and not heavy. */
export function isQuickWin(action: Action, projectsById: ReadonlyMap<string, Project>): boolean {
  const short = action.estimate !== undefined && action.estimate <= QUICK_WIN_MINUTES;
  const light = action.energy === "low" ? true : action.energy === "high" ? false : short;
  return action.status === "next" && belongsToCurrentWork(action, projectsById) && light;
}

/** Without a Project, or in an Active one: what the board counts as current work. */
export function belongsToCurrentWork(action: Action, projectsById: ReadonlyMap<string, Project>): boolean {
  if (!action.projectId) return true;
  return projectsById.get(action.projectId)?.status === "active";
}

/**
 * Whether an Action can be done in the contexts the person says are possible now. Unlike a mode, a
 * context isn't a matter of taste: nobody mows the lawn from the train. An Action without one always can.
 */
function possibleHere(action: Action, answers: CheckInAnswers): boolean {
  const needs = action.context?.trim().toLowerCase();
  return !needs || !answers.contexts.length || answers.contexts.some((context) => context.trim().toLowerCase() === needs);
}

/**
 * How an Action's mode fits: the mode the person says they are in, or "restless" from the check-in.
 * An Action without a mode stays where it is, since a missing detail says nothing about it.
 */
function modeScore(action: Action, answers: CheckInAnswers): number {
  const has = action.mode?.trim().toLowerCase();
  if (!has) return 0;
  const wanted = answers.mode.trim().toLowerCase();
  if (wanted) return has === wanted ? MODE_FITS : -MODE_DIFFERS;
  return answers.restless && has === "restless" ? MODE_FITS : 0;
}

/**
 * Calendar Actions whose time has come: under way or about to start, today's without a time of day,
 * and those whose time went by without a tick. They were decided on already, so neither energy nor
 * the time there is leaves them out. The board's Today strip shows the same ones.
 */
function calendarCandidates(input: NextMoveInput): Candidate[] {
  const { now, today } = input;
  return input.actions.flatMap((action): Candidate[] => {
    if (action.status !== "scheduled") return [];
    const schedule = actionSchedule(action.scheduledStart, action.durationMinutes);
    if (!schedule) return [];
    let fact: string;
    let fixed = false;
    if (schedule.kind === "all-day") {
      if (schedule.date > today) return [];
      fact = schedule.date === today ? "on the calendar today" : `was planned for ${displayDate(schedule.date)}`;
    } else {
      const start = new Date(schedule.start);
      const end = new Date(start.getTime() + schedule.durationMinutes * 60_000);
      if (start.getTime() - now.getTime() > CALENDAR_LEAD_MINUTES * 60_000) return [];
      fixed = end > now;
      const day = localDate(start);
      fact = !fixed
        ? `was planned for ${day === today ? clock(start) : displayDate(day)}`
        : start > now ? `starts at ${clock(start)}` : `now, until ${clock(end)}`;
    }
    return [{
      ...actionCandidate(input, action),
      ...(schedule.kind === "timed" ? { minutes: schedule.durationMinutes } : {}),
      facts: [fact, ...(action.focus ? ["in focus"] : [])],
      ...(fixed ? { fixed: true } : {}),
      score: fixed ? 85 : 75,
    }];
  });
}

/** What every Action's suggestion shows, before its facts and score. */
function actionCandidate(input: NextMoveInput, action: Action): Omit<Candidate, "facts" | "score"> {
  const project = action.projectId ? input.breadcrumbs.get(action.projectId) : undefined;
  const focusProject = focusAbove(action.projectId, input.projectsById);
  return {
    id: `actions:${action.id}`,
    bucket: "actions",
    label: "Action",
    ref: action.id,
    title: action.title,
    ...(action.estimate ? { minutes: action.estimate } : {}),
    energy: action.energy === "low" || action.energy === "high" ? action.energy : "normal",
    ...(project ? { project } : {}),
    ...(action.context ? { context: action.context } : {}),
    ...(action.mode ? { mode: action.mode } : {}),
    ...(action.focus ? { focus: true } : {}),
    ...(focusProject ? { focusProject: plainTitle(focusProject.title) } : {}),
    act: { kind: "open-action", actionId: action.id },
  };
}

/**
 * Lifts one step of each Project in focus: the first of its steps among these candidates, so one that
 * isn't possible here, or doesn't fit, gives way to a later one of the same Project.
 */
function withProjectSteps(input: NextMoveInput, fitting: readonly Candidate[]): Candidate[] {
  const byAction = new Map(fitting.map((candidate) => [candidate.ref, candidate]));
  const along = new Map(input.focusedProjects.flatMap(({ steps, lastWorked }, turn) => {
    const step = steps.find((action) => byAction.has(action.id));
    return step ? [[step.id, { turn, lastWorked }] as const] : [];
  }));
  return fitting.map((candidate) => {
    const step = along.get(candidate.ref);
    if (!step) return candidate;
    // One with a star of its own is lifted for that already, and a little higher.
    if (candidate.focus) return { ...candidate, along: step };
    return { ...candidate, along: step, facts: [...candidate.facts, "next step of a Project in focus"], score: candidate.score + 18 - Math.min(step.turn, 4) };
  });
}

/**
 * Actions starred themselves, then the steps of Projects in focus, then the rest, each by score. They
 * hand their scores on in that order, so among meals, walks and appointments the Actions together
 * stand where they did. One for another mode than the person says they are in isn't put first.
 */
function inFocusFirst(input: NextMoveInput, all: readonly Candidate[]): Candidate[] {
  const wanted = input.answers.mode.trim().toLowerCase();
  const place = (candidate: Candidate) => {
    const has = candidate.mode?.trim().toLowerCase();
    if (wanted && has && has !== wanted) return 2;
    return candidate.focus ? 0 : candidate.along ? 1 : 2;
  };
  const scores = all.map((candidate) => candidate.score).sort((left, right) => right - left);
  return [...all]
    .sort((left, right) => heavyLast(input, left, right) || place(left) - place(right) || right.score - left.score)
    .map((candidate, index) => ({ ...candidate, score: scores[index]! }));
}

/** While low energy is only guessed, heavy Actions come after all others, whatever is in focus; the one being done keeps its place. */
function heavyLast(input: NextMoveInput, left: Candidate, right: Candidate): number {
  if (!input.guessedLow) return 0;
  const heavy = (candidate: Candidate) => candidate.energy === "high" && candidate.ref !== input.startedActionId ? 1 : 0;
  return heavy(left) - heavy(right);
}

function rankedActions(input: NextMoveInput): Candidate[] {
  return inFocusFirst(input, withProjectSteps(input, fittingActions(input)));
}

function actionCandidates(input: NextMoveInput): Candidate[] {
  return rankedActions(input)
    .filter((candidate, index) => index < ACTION_LIMIT || candidate.along !== undefined || candidate.ref === input.startedActionId);
}

/** The Next Actions that fit the person, the place and the time, each with its score. */
function fittingActions(input: NextMoveInput): Candidate[] {
  const { answers, today } = input;
  const level = capacityLevel(answers);
  const available = input.minutes;
  const soon = addLocalDays(today, 3);
  const started = (action: Action) => action.id === input.startedActionId;
  return input.actions
    .filter((action) => action.status === "next" && belongsToCurrentWork(action, input.projectsById) && action.context !== input.readingContext)
    .filter((action) => started(action) || possibleHere(action, answers))
    .filter((action) => started(action) || !(level === "low" && !input.guessedLow && action.energy === "high"))
    .filter((action) => started(action) || action.estimate === undefined || action.estimate <= available)
    .map((action) => {
      const facts: string[] = [];
      let score = 50;
      const quick = isQuickWin(action, input.projectsById);
      if (actionNeedsAttention(action, today)) {
        score += 30;
        facts.push("overdue");
      } else if (action.due === today) {
        score += 30;
        facts.push("due today");
      } else if (action.due && action.due <= soon) {
        score += 10;
        facts.push("due soon");
      }
      if (action.focus) {
        score += 20;
        facts.push("in focus");
      }
      if (quick && (level === "low" || available <= QUICK_WIN_MINUTES || answers.stress >= 4)) {
        score += 10;
        facts.push("quick win");
      }
      const age = openFor(action, today);
      // For the person to weigh; an old Action isn't put higher for its age.
      if (age) facts.push(`open for ${age}`);
      if ((action.energy === "high" && level === "high") || (action.energy === "low" && level === "low")) score += 10;
      if (action.energy === "high" && level === "normal") score -= 5;
      score += modeScore(action, answers);
      // The board's own order breaks ties: lower priority first.
      score -= Math.min(5, (action.priority ?? 1_000) / 1_000);
      return { ...actionCandidate(input, action), facts, score } satisfies Candidate;
    });
}

function processCandidates(input: NextMoveInput): Candidate[] {
  const { answers } = input;
  const level = capacityLevel(answers);
  const available = input.minutes;
  const result: Candidate[] = [];
  if (input.inbox.count > 0) {
    const facts = [`${input.inbox.count} Item${input.inbox.count === 1 ? "" : "s"}`];
    let score = 40 + Math.min(20, input.inbox.count);
    if (input.inbox.oldestDays >= 2) {
      score += 10;
      facts.push(`oldest ${input.inbox.oldestDays} days`);
    }
    if (level === "low") score -= 10;
    result.push({
      id: "process:inbox",
      bucket: "process",
      label: "Processing",
      ref: "inbox",
      title: input.inbox.count === 1 ? "Process the Inbox Item" : `Process the Inbox (${input.inbox.count} Items)`,
      minutes: Math.min(available, roundTo(Math.max(5, input.inbox.count * 2), 5)),
      energy: "normal",
      facts,
      act: { kind: "process-inbox" },
      score,
    });
  }
  if (input.feedsUnread > 0) {
    result.push({
      id: "process:feeds",
      bucket: "process",
      label: "Processing",
      ref: "feeds",
      title: `Go through the feeds (${input.feedsUnread} new)`,
      minutes: Math.min(available, 15),
      energy: "low",
      facts: [`${input.feedsUnread} unread`],
      act: { kind: "open-feeds" },
      score: 20 + (level === "low" ? 10 : 0),
    });
  }
  return result;
}

function sittingCandidates(input: NextMoveInput): Candidate[] {
  const { answers, sitting } = input;
  if (sitting.running) {
    return [{
      id: "sitting:running",
      bucket: "sitting",
      label: "Sitting",
      ref: "running",
      title: `Go back to the Sitting on ${sitting.running.title}`,
      facts: ["running now"],
      act: { kind: "sitting", projectId: sitting.running.projectId },
      score: 90,
    }];
  }
  const available = input.minutes;
  if (available < 25) return [];
  const level = capacityLevel(answers);
  const minutes = available >= 120 && level === "high" ? 90 : available >= 60 && level !== "low" ? 50 : 25;
  const focused = input.actions.filter((action) => action.status === "next" && action.focus
    && belongsToCurrentWork(action, input.projectsById) && possibleHere(action, answers));
  const byProject = new Map<string, number>();
  for (const action of focused) byProject.set(action.projectId ?? "", (byProject.get(action.projectId ?? "") ?? 0) + 1);
  const spread = byProject.size > 1 || byProject.has("");
  // Without an Action in focus, the Project in focus whose turn it is.
  const inTurn = input.focusedProjects.find(({ steps }) => steps.some((action) => possibleHere(action, answers)));
  const projectId = spread ? "" : [...byProject.keys()][0] ?? inTurn?.project.id;
  if (projectId === undefined) return [];
  const name = projectId ? input.breadcrumbs.get(projectId) ?? "the Project" : "the Actions in focus";
  let score = 40 + capacity(answers) * 3;
  if (answers.restless) score -= 15;
  if (sitting.minutesWithoutBreak >= 90) score -= 20;
  return [{
    id: `sitting:${projectId || "focus"}`,
    bucket: "sitting",
    label: "Sitting",
    ref: projectId || "focus",
    title: `A ${minutes}-minute Sitting on ${name}`,
    minutes,
    energy: minutes >= 50 ? "high" : "normal",
    facts: [focused.length ? `${focused.length} Action${focused.length === 1 ? "" : "s"} in focus` : "a Project in focus"],
    ...(projectId ? { project: name } : {}),
    act: { kind: "sitting", projectId },
    score,
  }];
}

function checklistCandidates(input: NextMoveInput): Candidate[] {
  const { answers, sitting } = input;
  const result: Candidate[] = [];
  if (input.dailyChecklist) {
    result.push({
      id: `checklists:${input.dailyChecklist.path}`,
      bucket: "checklists",
      label: "Checklist",
      ref: input.dailyChecklist.path,
      title: `Run the daily checklist “${input.dailyChecklist.title}”`,
      minutes: 10,
      energy: "low",
      facts: ["not done today"],
      act: { kind: "checklist", path: input.dailyChecklist.path },
      score: 45,
    });
  }
  const stoppedEarly = sitting.recent?.stoppedEarly === true;
  if (input.focusReset && input.focusReset.path !== input.dailyChecklist?.path && (stoppedEarly || answers.stress >= 4 || answers.restless)) {
    result.push({
      id: `checklists:${input.focusReset.path}`,
      bucket: "checklists",
      label: "Checklist",
      ref: input.focusReset.path,
      title: `Regain focus with “${input.focusReset.title}”`,
      minutes: 5,
      energy: "low",
      facts: stoppedEarly ? ["the last Sitting stopped early"] : answers.stress >= 4 ? ["stressed"] : ["restless"],
      act: { kind: "checklist", path: input.focusReset.path },
      score: 35 + (stoppedEarly ? 15 : 0),
    });
  }
  return result;
}

function bodyCandidates(input: NextMoveInput): Candidate[] {
  const { answers, health, now, sitting } = input;
  const hour = now.getHours() + now.getMinutes() / 60;
  const available = input.minutes;
  const level = capacityLevel(answers);
  const result: Candidate[] = [];
  const body = (ref: string, title: string, score: number, facts: string[], minutes: number): Candidate => ({
    id: `body:${ref}`, bucket: "body", label: "Body", ref, title, minutes: Math.min(minutes, available), energy: "low", facts, act: { kind: "none" }, score,
  });

  // A walk: restlessness, little time outside or few steps, a long stretch of focus.
  const walkFacts: string[] = [];
  let walk = 20;
  if (answers.restless) {
    walk += 25;
    walkFacts.push("restless");
  }
  if (health.outsideMinutes !== undefined && health.outsideMinutes < 30 && hour >= 8 && hour < 17) {
    walk += 15;
    walkFacts.push(`${health.outsideMinutes} min outside today`);
  }
  if (health.steps !== undefined && health.steps < 4_000 && hour >= 14) {
    walk += 10;
    walkFacts.push(`${health.steps} steps`);
  }
  if (sitting.minutesWithoutBreak >= 90) {
    walk += 15;
    walkFacts.push(`${sitting.minutesWithoutBreak} min of focus without a break`);
  }
  if (level === "low") walk += 5;
  if (hour >= 21 || hour < 6) walk -= 25;
  result.push(body("walk", available <= 15 ? "A short walk around the block" : "Take a walk outside", walk, walkFacts, available <= 15 ? 10 : 20));

  // Food: hungry, or the last meal long ago at a mealtime.
  const sinceMeal = minutesSince(health.lastMeal, now);
  const mealtime = (hour >= 11.5 && hour < 14.5) || (hour >= 18 && hour < 21);
  if (answers.hungry || (sinceMeal !== null && sinceMeal >= 270 && mealtime)) {
    const facts = [
      ...(answers.hungry ? ["hungry"] : []),
      ...(sinceMeal !== null ? [`last meal ${hoursText(sinceMeal)} ago`] : []),
    ];
    // Hungry means food before work, even overdue work.
    result.push(body("food", "Eat something proper", answers.hungry ? 95 : 35, facts, 20));
  }

  // Drink: always cheap; near the top when thirsty.
  result.push(body("drink", "Drink a glass of water", answers.thirsty ? 80 : 10, answers.thirsty ? ["thirsty"] : [], 2));

  // A break: tired, or long focus.
  if (answers.tiredness >= 4 || sitting.minutesWithoutBreak >= 50) {
    const facts = [
      ...(answers.tiredness >= 4 ? ["tired"] : []),
      ...(sitting.minutesWithoutBreak >= 50 ? [`${sitting.minutesWithoutBreak} min of focus`] : []),
    ];
    result.push(body("break", "Take a 10-minute break away from the screen", 30 + (answers.tiredness - 3) * 8, facts, 10));
  }
  if (answers.tiredness >= 5 && hour >= 12 && hour < 16 && available >= 30) {
    const facts = ["very tired", ...(health.sleepScore !== undefined ? [`sleep score ${health.sleepScore}`] : [])];
    result.push(body("nap", "A 20-minute nap", 40 + (health.sleepScore !== undefined && health.sleepScore < 70 ? 15 : 0), facts, 25));
  }
  if (hour >= 21) {
    result.push(body("wind-down", "Wind down for the night", 35 + answers.tiredness * 5, [`${pad(now.getHours())}:${pad(now.getMinutes())}`], 30));
  }
  return result;
}

function readingCandidates(input: NextMoveInput): Candidate[] {
  const { answers } = input;
  const level = capacityLevel(answers);
  const available = input.minutes;
  return input.actions
    .filter((action) => action.status === "next" && action.context === input.readingContext && belongsToCurrentWork(action, input.projectsById))
    .filter((action) => action.id === input.startedActionId || action.estimate === undefined || action.estimate <= available)
    .sort((left, right) => (right.focus ? 1 : 0) - (left.focus ? 1 : 0) || right.created.localeCompare(left.created) || right.id.localeCompare(left.id))
    .filter((action, index) => index < READING_LIMIT || action.id === input.startedActionId)
    .map((action) => ({
      id: `reading:${action.id}`,
      bucket: "reading",
      label: "Reading",
      ref: action.id,
      title: action.title,
      minutes: action.estimate ?? Math.min(available, 30),
      energy: "low",
      facts: action.focus ? ["in focus"] : [],
      context: input.readingContext,
      ...(action.mode ? { mode: action.mode } : {}),
      ...(action.focus ? { focus: true } : {}),
      act: { kind: "open-action", actionId: action.id },
      score: 25 + (level === "low" ? 10 : 0) + (available >= 30 ? 5 : 0) + (action.focus ? 10 : 0) + modeScore(action, answers),
    } satisfies Candidate));
}

function listCandidates(input: NextMoveInput): Candidate[] {
  const { answers, now } = input;
  const level = capacityLevel(answers);
  const available = input.minutes;
  const hour = now.getHours();
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  const workHours = !weekend && hour >= 9 && hour < 17;
  return input.lists.flatMap((list) => {
    if (list.minutes !== undefined && list.minutes > available) return [];
    if (list.energy === "high" && level === "low") return [];
    let score = 15;
    const facts: string[] = [];
    if (list.when === "evening" && hour >= 18) {
      score += 15;
      facts.push("evening");
    }
    if (list.when === "weekend" && weekend) {
      score += 15;
      facts.push("weekend");
    }
    if (list.when === "break" && input.sitting.minutesWithoutBreak >= 50) score += 10;
    if (workHours && (list.when === "evening" || list.when === "weekend")) score -= 20;
    if (list.energy === "low" && level === "low") score += 10;
    return list.items.slice(0, LIST_ITEM_LIMIT).map((item, index) => ({
      id: `list:${list.path}#${index}`,
      bucket: "list",
      label: list.title,
      ref: `${list.path}#${index}`,
      title: item,
      ...(list.minutes !== undefined ? { minutes: list.minutes } : {}),
      ...(list.energy ? { energy: list.energy } : {}),
      facts,
      act: { kind: "open-note", path: list.path },
      // The first items of a list come first.
      score: score - index,
    } satisfies Candidate));
  });
}

/**
 * The person's Steam games beside their lists. They are leisure, so working hours put them later and
 * evenings and weekends sooner. One that stands on a list already isn't offered twice.
 */
function steamCandidates(input: NextMoveInput): Candidate[] {
  if (input.minutes < LEAST_GAME_MINUTES) return [];
  const hour = input.now.getHours();
  const weekend = input.now.getDay() === 0 || input.now.getDay() === 6;
  const score = weekend || hour >= 18 ? 30 : hour >= 9 && hour < 17 ? -5 : 15;
  const listed = new Set(input.lists.flatMap((list) => list.items.slice(0, LIST_ITEM_LIMIT)).map((item) => sameName(plainTitle(item))));
  return input.games.filter((game) => !listed.has(sameName(game.name))).slice(0, STEAM_LIMIT).map((game, index) => ({
    id: `list:steam:${game.id}`,
    bucket: "list",
    label: "Steam",
    ref: `steam:${game.id}`,
    title: game.name,
    facts: gameFacts(game),
    act: { kind: "open-game", appId: game.id },
    score: score - index,
  } satisfies Candidate));
}

/**
 * Reads a list note: its open list lines are the items (`- Hades`, `- [ ] Outer Wilds`), ticked
 * ones are done and left out, and the frontmatter gives defaults (`minutes`, `energy`, `when`).
 */
export function parseListNote(path: string, markdown: string, frontmatter: Record<string, unknown> | undefined): ListNote {
  const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  const items: string[] = [];
  let inFrontmatter = markdown.startsWith("---");
  let inCode = false;
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    if (inFrontmatter) {
      if (index > 0 && /^---\s*$/.test(line)) inFrontmatter = false;
      continue;
    }
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    if (inCode) continue;
    const match = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[(.)\]\s+)?(.+)$/.exec(line);
    if (!match) continue;
    if (match[1] !== undefined && match[1] !== " ") continue;
    const text = match[2]!.trim();
    if (text) items.push(text);
  }
  const minutes = Number(frontmatter?.minutes);
  const energy = frontmatter?.energy;
  const when = frontmatter?.when;
  return {
    path,
    title,
    ...(Number.isFinite(minutes) && minutes > 0 ? { minutes: Math.round(minutes) } : {}),
    ...(energy === "low" || energy === "normal" || energy === "high" ? { energy } : {}),
    when: (LIST_WHENS as readonly unknown[]).includes(when) ? when as ListWhen : "any",
    items,
  };
}

/**
 * Focused minutes since the last real break: the running session, then filed sessions back in
 * time as long as each ended less than `BREAK_GAP_MINUTES` before the next one started.
 */
export function minutesWithoutBreak(
  sessions: readonly { startedAt: string; endedAt: string; focusedSeconds: number }[],
  running: { startedAt: string; focusedSeconds: number } | null,
  now: Date,
): number {
  let seconds = running?.focusedSeconds ?? 0;
  let edge = running ? Date.parse(running.startedAt) : now.getTime();
  for (const session of sessions) {
    const ended = Date.parse(session.endedAt);
    if (Number.isNaN(ended) || edge - ended > BREAK_GAP_MINUTES * 60_000) break;
    seconds += session.focusedSeconds;
    edge = Date.parse(session.startedAt);
    if (Number.isNaN(edge)) break;
  }
  return Math.round(seconds / 60);
}

/** Minutes since a local `HH:MM` today, or `null` when there is none or it is later than now. */
export function minutesSince(clock: string | undefined, now: Date): number | null {
  if (!clock) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const minutes = now.getHours() * 60 + now.getMinutes() - (Number(match[1]) * 60 + Number(match[2]));
  return minutes >= 0 ? minutes : null;
}

function hoursText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  return `${Math.round(minutes / 30) / 2} h`;
}

function roundTo(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
