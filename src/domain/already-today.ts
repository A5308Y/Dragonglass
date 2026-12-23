/**
 * "Already today" on "What to do next?": what was done today, counted wider than Done Actions so
 * that opening the view rewards before anything new is done. Actions done, commitments let go of
 * (Cancelled), Sittings, checklist runs, the Weekly Review, an empty Inbox, and time chosen for the
 * body or something from a list.
 *
 * Read from what is recorded anyway (the index, the Sitting log, the checklist runs, the settings'
 * last Weekly Review, the check-ins), like the board's progress: no store, no counters. Nothing is
 * shown for what didn't happen; an empty day has no lines at all.
 */

import type { CheckIn } from "./check-in";
import { localDayOf } from "./progress";
import { plainTitle } from "./text";

/** Titles named on one line before the rest are counted ("and 2 more"). */
export const TODAY_TITLES = 3;

export type TodayKind = "done" | "let-go" | "sittings" | "checklists" | "review" | "inbox" | "cared";

export interface TodayLine {
  kind: TodayKind;
  text: string;
  /** The titles behind it, shortened to `TODAY_TITLES`; empty when the line says it all. */
  detail: string;
}

export interface AlreadyTodayInput {
  today: string;
  actions: readonly { title: string; status: string; completed?: string }[];
  sittings: readonly { endedAt: string; focusedSeconds: number; projectTitle: string }[];
  checklistRuns: readonly { title: string; finishedAt: string | null }[];
  /** The settings' `lastWeeklyReview`: the day no Project was left to review. */
  lastWeeklyReview: string;
  inboxCount: number;
  checkIns: readonly CheckIn[];
}

/** Buckets whose choice is time for oneself rather than work: the body and the lists (books, games…). */
const CARE_BUCKETS: ReadonlySet<string> = new Set(["body", "list"]);

export function alreadyToday(input: AlreadyTodayInput): TodayLine[] {
  const today = (value: string | null | undefined) => !!value && localDayOf(value) === input.today;
  const lines: TodayLine[] = [];

  const ended = (status: string) => input.actions
    .filter((action) => action.status === status && today(action.completed))
    .sort((left, right) => (right.completed ?? "").localeCompare(left.completed ?? ""))
    .map((action) => plainTitle(action.title));
  const done = ended("done");
  if (done.length) lines.push({ kind: "done", text: `✓ ${count(done.length, "Action")} done`, detail: titles(done) });
  const letGo = ended("cancelled");
  if (letGo.length) lines.push({ kind: "let-go", text: `Let go of ${count(letGo.length, "commitment")}`, detail: titles(letGo) });

  const sittings = input.sittings.filter((session) => today(session.endedAt));
  if (sittings.length) {
    const minutes = Math.round(sittings.reduce((sum, session) => sum + session.focusedSeconds, 0) / 60);
    lines.push({
      kind: "sittings",
      text: `${durationText(minutes)} focused in ${count(sittings.length, "Sitting")}`,
      detail: titles(unique(sittings.map((session) => session.projectTitle))),
    });
  }

  const runs = input.checklistRuns.filter((run) => today(run.finishedAt));
  if (runs.length) {
    lines.push({ kind: "checklists", text: `Ran ${count(runs.length, "checklist")}`, detail: titles(unique(runs.map((run) => run.title))) });
  }

  if (input.lastWeeklyReview === input.today) lines.push({ kind: "review", text: "Reviewed every Project that was due", detail: "" });

  const cared = unique(input.checkIns
    .filter((entry) => !entry.deleted && entry.chosen && CARE_BUCKETS.has(entry.chosen.bucket) && today(entry.chosen.at))
    .sort((left, right) => (right.chosen?.at ?? "").localeCompare(left.chosen?.at ?? ""))
    .map((entry) => entry.chosen!.title));
  if (cared.length) lines.push({ kind: "cared", text: "Made time for yourself", detail: titles(cared) });

  // A state rather than a deed, but one worth seeing: shown only next to something done, so an
  // empty Inbox on a quiet morning doesn't read as the day's work.
  if (input.inboxCount === 0 && lines.length) lines.push({ kind: "inbox", text: "Inbox is clear", detail: "" });
  return lines;
}

function titles(list: readonly string[]): string {
  const shown = list.slice(0, TODAY_TITLES).join(" · ");
  return list.length > TODAY_TITLES ? `${shown} and ${list.length - TODAY_TITLES} more` : shown;
}

function unique(list: readonly string[]): string[] {
  return [...new Set(list.map((title) => title.trim()).filter(Boolean))];
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

function durationText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}
