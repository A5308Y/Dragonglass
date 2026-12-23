import { compareSteps, projectInFocus } from "./project-focus";
import { projectArea } from "./project-hierarchy";
import { localDayOf } from "./progress";
import { projectReviewMembers, reviewRoots } from "./project-review";
import { plainTitle } from "./text";
import type { Action, GtdSnapshot, Project } from "./types";
import { reviewedSince } from "./weekly-review";
import { daysBetween } from "../utils/date";

/**
 * The weekly overview: every active Project on one page, once a week. The Project Review looks at
 * one Project at a time; only here can they be compared, and counted.
 */

/** From how many weeks on a Project says that nothing was done. */
export const QUIET_WEEKS = 5;

export interface OverviewProject {
  id: string;
  title: string;
  /** Its area, `""` without one. */
  area: string;
  /** What happens next in the tree. */
  next: string;
  /** How many weeks nothing was done on it, 0 below `QUIET_WEEKS`. */
  quietWeeks: number;
  /** Whether it is in focus; see `project-focus.ts`. */
  focus: boolean;
}

export interface Overview {
  /** By area, those without one last, and by title inside it. */
  projects: OverviewProject[];
  /** Top-level Projects made, and completed, after the last overview; 0 before the first. */
  added: number;
  completed: number;
}

/** Whether a week has passed since the last overview, or there was none yet. */
export function overviewDue(lastOverview: string, today: string): boolean {
  return lastOverview === "" || lastOverview < reviewedSince(today);
}

export function overview(snapshot: GtdSnapshot, lastOverview: string, today: string): Overview {
  const byProject = new Map<string, Action[]>();
  for (const action of snapshot.actions) {
    if (!action.projectId) continue;
    const known = byProject.get(action.projectId);
    if (known) known.push(action);
    else byProject.set(action.projectId, [action]);
  }
  const projects = reviewRoots(snapshot).map(({ root }): OverviewProject => {
    const members = projectReviewMembers(root, snapshot.projects);
    const actions = (of: readonly Project[]) => of.flatMap((project) => byProject.get(project.id) ?? []);
    return {
      id: root.id,
      title: plainTitle(root.title),
      area: projectArea(root.id, snapshot.projectsById) ?? "",
      next: nextStep(actions(members.filter((project) => project.status === "active"))),
      quietWeeks: quietWeeks(root, actions(members), today),
      focus: projectInFocus(root),
    };
  });
  const areaOrder = (left: string, right: string) => Number(left === "") - Number(right === "")
    || left.toLowerCase().localeCompare(right.toLowerCase()) || left.localeCompare(right);
  projects.sort((left, right) => areaOrder(left.area, right.area) || left.title.localeCompare(right.title));
  const top = snapshot.projects.filter((project) => !project.parentProjectId && lastOverview !== "");
  return {
    projects,
    added: top.filter((project) => project.status === "active" && (project.created ?? "").slice(0, 10) > lastOverview).length,
    completed: top.filter((project) => project.status === "completed" && (localDayOf(project.completed ?? "") ?? "") > lastOverview).length,
  };
}

/** The step a Project in focus would bring along; what is only waited for comes last. */
function nextStep(actions: readonly Action[]): string {
  const next = actions.filter((action) => action.status === "next").sort(compareSteps);
  const first = next[0] ?? actions.find((action) => action.status === "scheduled");
  if (first) return plainTitle(first.title);
  const waiting = actions.find((action) => action.status === "waiting");
  return waiting ? `Waiting: ${plainTitle(waiting.title)}` : "Nothing is planned";
}

function quietWeeks(root: Project, actions: readonly Action[], today: string): number {
  const last = actions.reduce((latest, action) => {
    const day = action.status === "done" ? localDayOf(action.completed ?? "") ?? "" : "";
    return day > latest ? day : latest;
  }, (root.created ?? "").slice(0, 10));
  const weeks = Math.floor(daysBetween(last, today) / 7);
  return weeks >= QUIET_WEEKS ? weeks : 0;
}
