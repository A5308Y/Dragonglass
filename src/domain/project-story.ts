/**
 * The moment a Project is finished: what it took, told from what the vault and the Sitting log
 * already hold (the tree's Done Actions and the Sittings spent on it). Nothing is stored for it.
 * Like the board's moment for an Action, it shows finished work only: no points, no score.
 */

import { localDayOf } from "./progress";
import { projectDescendants } from "./project-tree";
import { plainTitle } from "./text";
import type { Action, Project } from "./types";
import { parseDateOnly } from "../utils/date";

export interface ProjectStory {
  title: string;
  /** Local day the Project was created, `YYYY-MM-DD`, when its note says. */
  started: string | null;
  /** Days from start to today, counting both; `null` without a start. */
  days: number | null;
  /** Done Actions in the Project and every Project below it. */
  actionsDone: number;
  /** Sub-projects finished on the way (Completed, at any depth). */
  subprojectsDone: number;
  /** Minutes focused in Sittings spent on the tree. */
  sittingMinutes: number;
  sittings: number;
  /** The first and the last Action finished, by when they were done. */
  firstAction: string | null;
  lastAction: string | null;
}

export interface StorySitting {
  projectId: string;
  focusedSeconds: number;
}

export function projectStory(
  projectId: string,
  projects: readonly Project[],
  actions: readonly Pick<Action, "projectId" | "status" | "completed" | "title">[],
  sittings: readonly StorySitting[],
  today: string,
): ProjectStory {
  const project = projects.find((candidate) => candidate.id === projectId);
  if (!project) throw new Error("This Project no longer exists.");
  const below = projectDescendants(projectId, projects);
  const tree = new Set([projectId, ...below.map((child) => child.id)]);
  const done = actions
    .filter((action) => action.status === "done" && action.projectId !== undefined && tree.has(action.projectId))
    .sort((left, right) => (left.completed ?? "").localeCompare(right.completed ?? ""));
  const spent = sittings.filter((session) => tree.has(session.projectId));
  const started = project.created ? localDayOf(project.created) : null;
  return {
    title: plainTitle(project.title),
    started,
    days: started ? daysBetween(started, today) + 1 : null,
    actionsDone: done.length,
    subprojectsDone: below.filter((child) => child.status === "completed").length,
    sittingMinutes: Math.round(spent.reduce((total, session) => total + session.focusedSeconds, 0) / 60),
    sittings: spent.length,
    firstAction: done[0] ? plainTitle(done[0].title) : null,
    lastAction: done.length > 1 ? plainTitle(done.at(-1)!.title) : null,
  };
}

function daysBetween(from: string, to: string): number {
  const start = parseDateOnly(from);
  const end = parseDateOnly(to);
  if (!start || !end) return 0;
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000));
}

/** "2 h 15 min", "45 min": how long the Sittings on it took. */
export function focusedTime(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
