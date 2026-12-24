/**
 * The report a theme can show when a Sitting ends: what it was for, and how far its Project has come. Told from the
 * filed session and the notes, and never stored. Like the other moments it shows finished work only: no points.
 */

import { projectDescendants } from "./project-tree";
import type { SittingSession } from "./sitting";
import { plainTitle } from "./text";
import type { Action, Project } from "./types";

/** The meter has this many steps at most, one an Action where they fit. */
const MOST_STEPS = 12;

export interface SittingReport {
  title: string;
  intention: string;
  /** The Project, the checklist or the Actions in focus. */
  subject: string;
  focusedMinutes: number;
  plannedMinutes: number;
  /** Titles of the Actions finished during the Sitting. */
  finished: string[];
  /** The Project's Actions; `null` for a Sitting without a Project. */
  progress: { done: number; total: number; steps: number; before: number; after: number } | null;
}

export function sittingReport(
  session: SittingSession,
  projects: readonly Project[],
  actions: readonly Pick<Action, "id" | "projectId" | "status" | "title">[],
): SittingReport {
  const finishedIds = new Set(session.completedActionIds);
  return {
    title: session.outcome === "achieved" ? "Achieved" : session.outcome === "partly" ? "Partly there" : "Sitting complete",
    intention: session.intention,
    subject: plainTitle(session.projectTitle),
    focusedMinutes: Math.round(session.focusedSeconds / 60),
    plannedMinutes: session.plannedMinutes,
    finished: actions.filter((action) => finishedIds.has(action.id)).map((action) => plainTitle(action.title)),
    progress: progressOf(session, finishedIds, projects, actions),
  };
}

function progressOf(
  session: SittingSession,
  finishedIds: ReadonlySet<string>,
  projects: readonly Project[],
  actions: readonly Pick<Action, "id" | "projectId" | "status">[],
): SittingReport["progress"] {
  if (!projects.some((project) => project.id === session.projectId)) return null;
  const tree = new Set([session.projectId, ...projectDescendants(session.projectId, projects).map((child) => child.id)]);
  const counted = actions.filter((action) => action.status !== "cancelled" && action.projectId !== undefined && tree.has(action.projectId));
  if (!counted.length) return null;
  // One finished a moment ago may not have been read again yet.
  const done = counted.filter((action) => action.status === "done" || finishedIds.has(action.id)).length;
  const now = counted.filter((action) => finishedIds.has(action.id)).length;
  const total = counted.length;
  const steps = Math.min(MOST_STEPS, total);
  // Rounded down, so a full meter means that everything is done.
  const step = (count: number): number => Math.floor((count / total) * steps);
  const after = step(done);
  // In a long Project one Action is less than a step; it still shows as the latest one.
  return { done, total, steps, before: now ? Math.min(step(done - now), Math.max(0, after - 1)) : after, after };
}
