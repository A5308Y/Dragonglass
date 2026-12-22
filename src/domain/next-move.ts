/**
 * "What to do next?": the candidates for the next move, gathered by rules from fixed buckets
 * (Actions, processing, a Sitting, checklists, the body, the reading list, and list notes such as
 * books, podcasts or games), each with a score from the check-in and the day's health values.
 *
 * `ruleRank` orders them without asking anyone, so the view can draw at once; a model may then
 * reorder them (`next-move-ranking.ts`). Everything here is pure: the host gathers the input.
 */

import { AVAILABLE_MINUTES, type CheckInAnswers, type DayHealth } from "./check-in";
import { actionNeedsAttention } from "./attention";
import type { Action, Project } from "./types";
import { addLocalDays } from "../utils/date";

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
/** A gap this long between Sittings counts as a break. */
const BREAK_GAP_MINUTES = 15;

/** "What to do next?" settings. */
export interface NextMoveSettings {
  /** The vault-relative JSON file holding the check-ins; Life Atlas reads it too. */
  checkInPath: string;
  /** The folder whose notes are lists to suggest from (books, podcasts, games…). */
  listsDirectory: string;
  /** The ChatGPT plan's model that ranks; empty uses the Chat's model. */
  model: string;
  /** Sends the day's health values with the check-in to the model. */
  sendHealth: boolean;
  /** Where the daily notes Life Atlas writes are; empty uses the core Daily notes settings. */
  dailyNoteFolder: string;
  /** Their file name as a date format (`YYYY-MM-DD`); empty uses the core Daily notes settings. */
  dailyNoteFormat: string;
}

export const DEFAULT_NEXT_MOVE: NextMoveSettings = {
  checkInPath: "GTD/check-ins.json",
  listsDirectory: "GTD/Lists",
  model: "",
  sendHealth: true,
  dailyNoteFolder: "",
  dailyNoteFormat: "",
};

export function parseNextMoveSettings(value: unknown): NextMoveSettings {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const path = (key: keyof NextMoveSettings) =>
    typeof saved[key] === "string" ? (saved[key] as string).trim().replace(/^\/+|\/+$/g, "") : "";
  return {
    checkInPath: path("checkInPath") || DEFAULT_NEXT_MOVE.checkInPath,
    listsDirectory: path("listsDirectory") || DEFAULT_NEXT_MOVE.listsDirectory,
    model: typeof saved.model === "string" ? saved.model.trim() : DEFAULT_NEXT_MOVE.model,
    sendHealth: saved.sendHealth !== false,
    dailyNoteFolder: path("dailyNoteFolder"),
    dailyNoteFormat: typeof saved.dailyNoteFormat === "string" ? saved.dailyNoteFormat.trim() : "",
  };
}

export type CandidateAct =
  | { kind: "open-action"; actionId: string }
  /** Opens the Sitting view on a Project; an empty id means the Actions in focus. */
  | { kind: "sitting"; projectId: string }
  | { kind: "process-inbox" }
  | { kind: "open-feeds" }
  | { kind: "checklist"; path: string }
  | { kind: "open-note"; path: string }
  /** Nothing to open: a walk, a glass of water. Choosing it is recorded all the same. */
  | { kind: "none" };

export type EnergyNeed = "low" | "normal" | "high";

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
  focus?: boolean;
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
  health: DayHealth;
  actions: readonly Action[];
  projectsById: ReadonlyMap<string, Project>;
  /** Project id → breadcrumb, for showing. */
  breadcrumbs: ReadonlyMap<string, string>;
  inbox: { count: number; oldestDays: number };
  feedsUnread: number;
  readingContext: string;
  sitting: SittingFacts;
  dailyChecklist: { path: string; title: string } | null;
  focusReset: { path: string; title: string } | null;
  lists: readonly ListNote[];
  /** Candidate ids set aside in the last few hours, which sink. */
  recentlyDismissed: ReadonlySet<string>;
}

/** How much the person has in them now: energy, less for tiredness, 1 to 5. */
export function capacity(answers: Pick<CheckInAnswers, "energy" | "tiredness">): number {
  return (answers.energy + (6 - answers.tiredness)) / 2;
}

export function capacityLevel(answers: Pick<CheckInAnswers, "energy" | "tiredness">): EnergyNeed {
  const value = capacity(answers);
  return value <= 2.25 ? "low" : value >= 3.75 ? "high" : "normal";
}

/** Every candidate for the next move, each with its score. */
export function candidates(input: NextMoveInput): Candidate[] {
  const all = [
    ...actionCandidates(input),
    ...processCandidates(input),
    ...sittingCandidates(input),
    ...checklistCandidates(input),
    ...bodyCandidates(input),
    ...readingCandidates(input),
    ...listCandidates(input),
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

/** What makes two gatherings' candidates the same suggestion. */
export function sameKey(candidate: Pick<Candidate, "id" | "bucket" | "title">): string {
  return candidate.bucket === "list" ? `${candidate.id}\n${candidate.title}` : candidate.id;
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

/** The rules' time slice: how long to give the first suggestion, and a line saying so. */
export function ruleSlice(first: Candidate | undefined, answers: CheckInAnswers): { minutes: number; line: string } {
  const available = AVAILABLE_MINUTES[answers.available];
  const level = capacityLevel(answers);
  const wanted = first?.minutes ?? (level === "high" ? 90 : level === "low" ? 25 : 50);
  const minutes = Math.max(5, Math.min(available, wanted));
  return { minutes, line: first ? `The next ${minutes} minutes: ${first.title}.` : `Take ${minutes} minutes for whatever fits.` };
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

function actionCandidates(input: NextMoveInput): Candidate[] {
  const { answers, today } = input;
  const level = capacityLevel(answers);
  const available = AVAILABLE_MINUTES[answers.available];
  const soon = addLocalDays(today, 3);
  return input.actions
    .filter((action) => action.status === "next" && belongsToCurrentWork(action, input.projectsById) && action.context !== input.readingContext)
    .filter((action) => !(level === "low" && action.energy === "high"))
    .filter((action) => action.estimate === undefined || action.estimate <= available)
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
      if ((action.energy === "high" && level === "high") || (action.energy === "low" && level === "low")) score += 10;
      if (action.energy === "high" && level === "normal") score -= 5;
      // The board's own order breaks ties: lower priority first.
      score -= Math.min(5, (action.priority ?? 1_000) / 1_000);
      const project = action.projectId ? input.breadcrumbs.get(action.projectId) : undefined;
      return {
        id: `actions:${action.id}`,
        bucket: "actions",
        label: "Action",
        ref: action.id,
        title: action.title,
        ...(action.estimate ? { minutes: action.estimate } : {}),
        energy: action.energy === "low" || action.energy === "high" ? action.energy : "normal",
        facts,
        ...(project ? { project } : {}),
        ...(action.context ? { context: action.context } : {}),
        ...(action.focus ? { focus: true } : {}),
        act: { kind: "open-action", actionId: action.id },
        score,
      } satisfies Candidate;
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, ACTION_LIMIT);
}

function processCandidates(input: NextMoveInput): Candidate[] {
  const { answers } = input;
  const level = capacityLevel(answers);
  const available = AVAILABLE_MINUTES[answers.available];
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
  const available = AVAILABLE_MINUTES[answers.available];
  if (available < 25) return [];
  const level = capacityLevel(answers);
  const minutes = available >= 120 && level === "high" ? 90 : available >= 60 && level !== "low" ? 50 : 25;
  const focused = input.actions.filter((action) => action.status === "next" && action.focus && belongsToCurrentWork(action, input.projectsById));
  const byProject = new Map<string, number>();
  for (const action of focused) byProject.set(action.projectId ?? "", (byProject.get(action.projectId ?? "") ?? 0) + 1);
  const spread = byProject.size > 1 || byProject.has("");
  const projectId = spread ? "" : [...byProject.keys()][0];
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
    facts: [`${focused.length} Action${focused.length === 1 ? "" : "s"} in focus`],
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
  const available = AVAILABLE_MINUTES[answers.available];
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
  const available = AVAILABLE_MINUTES[answers.available];
  return input.actions
    .filter((action) => action.status === "next" && action.context === input.readingContext && belongsToCurrentWork(action, input.projectsById))
    .filter((action) => action.estimate === undefined || action.estimate <= available)
    .sort((left, right) => (right.focus ? 1 : 0) - (left.focus ? 1 : 0) || right.created.localeCompare(left.created) || right.id.localeCompare(left.id))
    .slice(0, READING_LIMIT)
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
      ...(action.focus ? { focus: true } : {}),
      act: { kind: "open-action", actionId: action.id },
      score: 25 + (level === "low" ? 10 : 0) + (available >= 30 ? 5 : 0) + (action.focus ? 10 : 0),
    } satisfies Candidate));
}

function listCandidates(input: NextMoveInput): Candidate[] {
  const { answers, now } = input;
  const level = capacityLevel(answers);
  const available = AVAILABLE_MINUTES[answers.available];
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
