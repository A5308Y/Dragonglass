/**
 * One small piece of upkeep, for when Today has no easy Action to offer: there is always something
 * light to start with, and it is real work. Each is one thing and a few minutes, never "process the
 * whole Inbox". The last one writes an easy Action, so it is there even when all is clear, and it
 * makes the next easy suggestion.
 */

import type { Decision } from "./decisions";
import { actionLacks, FILL_IN_AT_LEAST } from "./missing-details";
import type { FocusedProject } from "./project-focus";
import { strandedProjects } from "./project-tree";
import { plainTitle } from "./text";
import type { GtdSnapshot } from "./types";

/** What an easy step written from here starts with; both can be changed in the form. */
export const EASY_STEP = { energy: "low", estimate: 5 } as const;

/** The details that say whether an Action is easy. */
const EASY_DETAILS = ["energy", "estimate"] as const;

export type Upkeep = { title: string; detail: string } & (
  | { step: "decide" }
  | { step: "review" }
  | { step: "details"; missing: (typeof EASY_DETAILS)[number] }
  | { step: "write"; projectId: string }
);

export interface UpkeepInput {
  snapshot: GtdSnapshot;
  today: string;
  /** What Decide would ask now, the first one first. */
  decisions: readonly Decision[];
  /** The Project trees due for a look, the first one first. */
  dueReviews: readonly string[];
  focusedProjects: readonly FocusedProject[];
  readingContext: string;
}

/** The one step to offer; `null` only without an Active Project and with nothing else open. */
export function upkeepStep(input: UpkeepInput): Upkeep | null {
  const { actions, projects, projectsById } = input.snapshot;
  const decision = input.decisions[0];
  if (decision) return { step: "decide", title: `Decide on “${plainTitle(decision.title)}”`, detail: "1 min" };

  const due = projectsById.get(input.dueReviews[0] ?? "");
  if (due) return { step: "review", title: `Look at the Project “${plainTitle(due.title)}”`, detail: "5 min, due for a look" };

  const gaps = EASY_DETAILS
    .map((missing) => ({ missing, count: actions.filter((action) => actionLacks(action, missing, projectsById, input.readingContext)).length }))
    .sort((left, right) => right.count - left.count)[0]!;
  if (gaps.count >= FILL_IN_AT_LEAST) {
    return {
      step: "details", missing: gaps.missing,
      title: gaps.missing === "energy" ? "Say how much energy a few Actions need" : "Say how long a few Actions take",
      detail: `5 min, ${gaps.count} don’t say, and some may be easy`,
    };
  }

  // The Project in focus whose turn it is, else another one each day.
  const stranded = new Set(strandedProjects(projects).map((entry) => entry.project.id));
  const active = projects.filter((project) => project.status === "active" && !stranded.has(project.id))
    .sort((left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id));
  const project = input.focusedProjects[0]?.project ?? active[Math.floor(Date.parse(input.today) / 86_400_000) % active.length];
  return project
    ? { step: "write", projectId: project.id, title: `Write one easy step for “${plainTitle(project.title)}”`, detail: "2 min, for when you want something light" }
    : null;
}
