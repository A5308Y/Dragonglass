import { actionKeepsFocus, isDoable } from "./action-status";
import type { Action, Project } from "./types";
import { daysBetween, displayDate, localDate } from "../utils/date";

/**
 * Projects in focus. There is one idea of focus: the star stands on what was starred, an Action or a
 * Project. A starred Project brings one step along at a time, the next one, so that starring it once a
 * week is enough: when that step is done, the one after it moves up by itself.
 */

/** From one more than this on, starring another Project asks which one can wait. */
export const PROJECTS_IN_FOCUS = 2;

export interface FocusedProject {
  project: Project;
  /** Its Next Actions, sub-projects included, the first to do first. Those of a sub-project with a star of its own are left to that one. */
  steps: Action[];
  /** Every open Action in its tree. */
  open: Action[];
  /** When something in its tree was last done, or a Sitting on it ended, in milliseconds. */
  lastWorked: number | undefined;
}

/** What a filed Sitting says about where the time went. */
export interface SittingOn {
  projectId: string;
  endedAt: string;
  focusActionIds?: readonly string[];
}

interface Entities {
  actions: readonly Action[];
  projects: readonly Project[];
  projectsById: ReadonlyMap<string, Project>;
}

/** Only Active Projects count: one that is parked or finished is no longer what comes first. */
export function projectInFocus(project: Project): boolean {
  return project.status === "active" && project.focusSince !== undefined;
}

/** A Project and those above it, from the bottom up. */
function upwards(projectId: string | undefined, projectsById: ReadonlyMap<string, Project>): Project[] {
  const line: Project[] = [];
  let project = projectId ? projectsById.get(projectId) : undefined;
  while (project && !line.includes(project)) {
    line.push(project);
    project = project.parentProjectId ? projectsById.get(project.parentProjectId) : undefined;
  }
  return line;
}

/** The nearest Project in focus an Action belongs to: its own, or one above it. */
export function focusAbove(projectId: string | undefined, projectsById: ReadonlyMap<string, Project>): Project | undefined {
  return upwards(projectId, projectsById).find(projectInFocus);
}

/** The step to do first: one with a star of its own, then the one due soonest, then by the board's own order. */
export function compareSteps(left: Action, right: Action): number {
  return Number(right.focus === true) - Number(left.focus === true)
    || (left.due ?? "9999").localeCompare(right.due ?? "9999")
    || (left.priority ?? Number.MAX_SAFE_INTEGER) - (right.priority ?? Number.MAX_SAFE_INTEGER)
    || left.created.localeCompare(right.created)
    || left.id.localeCompare(right.id);
}

/**
 * The Projects in focus, the one whose turn it is first: the one not worked on for longest. Without
 * the Sittings only what was done counts.
 */
export function focusedProjects({ actions, projects, projectsById }: Entities, sittings: readonly SittingOn[] = []): FocusedProject[] {
  const focused = new Map<string, FocusedProject>();
  for (const project of projects) {
    if (projectInFocus(project)) focused.set(project.id, { project, steps: [], open: [], lastWorked: undefined });
  }
  if (!focused.size) return [];

  const above = (projectId: string | undefined) => upwards(projectId, projectsById).flatMap((project) => focused.get(project.id) ?? []);
  const worked = (projectId: string | undefined, at: string | undefined) => {
    const time = Date.parse(at ?? "");
    if (Number.isNaN(time)) return;
    for (const entry of above(projectId)) entry.lastWorked = Math.max(entry.lastWorked ?? time, time);
  };
  const projectOf = new Map<string, string | undefined>();
  for (const action of actions) {
    projectOf.set(action.id, action.projectId);
    if (action.status === "done") worked(action.projectId, action.completed);
    if (!actionKeepsFocus(action.status) || projectsById.get(action.projectId ?? "")?.status !== "active") continue;
    const entries = above(action.projectId);
    for (const entry of entries) entry.open.push(action);
    if (action.status === "next") entries[0]?.steps.push(action);
  }
  for (const sitting of sittings) {
    if (sitting.projectId) worked(sitting.projectId, sitting.endedAt);
    else for (const id of sitting.focusActionIds ?? []) worked(projectOf.get(id), sitting.endedAt);
  }
  const all = [...focused.values()];
  for (const entry of all) entry.steps.sort(compareSteps);
  return all.sort((left, right) => (left.lastWorked ?? 0) - (right.lastWorked ?? 0)
    || left.project.focusSince!.localeCompare(right.project.focusSince!)
    || left.project.title.localeCompare(right.project.title));
}

/** The Actions that come along with a Project in focus, one for each. */
export function broughtAlong(focused: readonly FocusedProject[]): Set<string> {
  return new Set(focused.flatMap(({ steps }) => steps[0]?.id ?? []));
}

/** Why a Project in focus brings nothing along: there is no step yet, or it waits for a day or for someone. */
export interface StalledProject {
  project: Project;
  /** What it waits for; none when it has no open Action at all. */
  action: Action | undefined;
}

export function stalledProjects(focused: readonly FocusedProject[]): StalledProject[] {
  return focused
    .filter(({ open }) => !open.some((action) => action.status === "next"))
    .map(({ project, open }) => ({
      project,
      action: open.filter((action) => isDoable(action.status))
        .sort((left, right) => (left.scheduledStart ?? "").localeCompare(right.scheduledStart ?? ""))[0] ?? open[0],
    }));
}

/** When a Project was last worked on, as it stands behind its name; empty when it never was. */
export function lastWorkedText(lastWorked: number | undefined, now: Date): string {
  if (lastWorked === undefined) return "";
  const day = new Date(lastWorked);
  const days = daysBetween(localDate(day), localDate(now));
  if (days <= 0) return "worked on today";
  if (days === 1) return "last yesterday";
  return `last on ${days < 7 ? day.toLocaleDateString("en-GB", { weekday: "long" }) : displayDate(localDate(day))}`;
}
